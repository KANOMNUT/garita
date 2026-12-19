// PreToolUse hook (Bash, Monitor, PowerShell): `rtk hook claude`, then a plain `rtk ` on every command it left bare
// (user rule: every command runs through rtk, always). The command runs in the tool's own shell, so `cd` and exit
// codes stay native. rtk condenses output for a reader, so where a program reads it instead (a pipe, a file, `$(...)`, also
// through an enclosing group) the prefix is `rtk proxy `, which passes bytes through: `rtk git show x > f` would write a cut
// file, `rtk find logs | xargs rm` would get paths without `logs/`. Everywhere else `rtk proxy` is refused.
// Never raw: a shape the scanners below cannot rewrite, or rtk itself
// failing, is a deny telling the caller to prefix each command. Quotes and heredocs are never rewritten.
// Without rtk on PATH (a contributor's machine) there is nothing to route to: the prefixes are dropped, nothing is denied.
// Shell builtins stay bare: `rtk cd` finds no binary (rc=127) and they start no process to route.
// Native rtk.exe starts MSYS tools, whose runtime re-globs argv: `rtk grep -cE 'fo{1,2}$'`
// silently searches for "fo1$" and "fo2$". noglob must NOT be set globally: Claude Code (native)
// starts bash.exe with a quoted command line that noglob breaks. Also applied to `rtk` commands the
// model wrote itself (rtk passes those through). PowerShell: only `rtk ls` is undone (no ls binary).
// Bash -> native rtk.exe also path-converts a leading `/`: `rtk grep -c '/usr/bin'` silently searches for
// "C:/Program Files/Git/usr/bin". MSYS_NO_PATHCONV is scoped to text tools: rtk's own find/read/diff need the conversion.
// This file governs the project alone: the user-level copy (~/.claude/hooks/rtk-hook.mjs) exits
// without output when a project copy exists. Keep the two identical; never run `rtk init` here.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NOGLOB = 'MSYS="${MSYS:+$MSYS }noglob" ';
const NOPATHCONV = "MSYS_NO_PATHCONV=1 ";
const NATIVE_TOOLS = /^\s*(?:git|cargo|gh|pnpm|npm|npx|node|docker)\b/; // no MSYS child to re-glob, so no rewrite
// ponytail: only the tools whose args are usually regex or script text; other MSYS tools still get `/x` converted.
const TEXT_TOOLS = /^\s*(?:grep|egrep|fgrep|sed|awk|gawk|tr|cut)\b/;
// noglob also breaks MSYS's parsing of the \" Rust writes for an arg holding a literal `"` ("Trailing backslash").
// Such an arg is quoted, and MSYS never globs a quoted arg, so those segments keep globbing.
// ponytail: single-quote pairing by regex; a `|` or `'` inside quotes can fool it.
const literalDq = (seg) => /\\"/.test(seg) || (seg.match(/'[^']*'/g) ?? []).some((s) => s.includes('"'));
// `vars` = assignments already on this command, so a second pass over rewritten text adds nothing.
const envFor = (seg, vars) =>
  (/[*?[{]/.test(seg) && !NATIVE_TOOLS.test(seg) && !literalDq(seg) && !/\bMSYS=/.test(vars) ? NOGLOB : "") +
  (TEXT_TOOLS.test(seg) && /[\s='":,]\//.test(seg) && !vars.includes("MSYS_NO_PATHCONV=") ? NOPATHCONV : "");

class Unsafe extends Error {}
const unsafe = (why) => { throw new Unsafe(why); };
const SCRIPT_HINT = "a script path run directly, which rtk cannot start (use `rtk bash ./x.sh`, `rtk node x.mjs` or `rtk pnpm exec tsc`)";
const scriptPath = (w) => /[/\\]/.test(w) && !/\.(?:exe|cmd|bat|com)["']?$/i.test(w);
// `rtk proxy` and `rtk run` skip the filter, and `rtk run` hides its command in a quoted string. Flags may come first: `rtk -v run`.
const RAW_RTK = /^(?:\s+-\S+)*\s+(proxy|run)\b/;
// rtk's own subcommands, and JS tools that are not on PATH: `rtk proxy read` would find no binary, so these stay as written.
const RTK_ONLY = /^(?:\s+-\S+)*\s*(?:$|&?\d?[<>]|(?:read|smart|json|deps|log|summary|err|test|gain|cc-economics|config|discover|session|telemetry|learn|recall|pipe|trust|untrust|verify|hook-audit|rewrite|hook|help|init|format|lint|vitest|jest|tsc|next|prettier|playwright|prisma)\b)/;

// The edits for one command: `tail` = its text after `rtk`, or all of it when the prefix is missing (`add`).
const prefix = ({ at, add, data }, tail) => {
  const raw = add ? undefined : RAW_RTK.exec(tail)?.[1];
  if (raw === "run" || (raw && !data)) unsafe(`\`rtk ${raw}\` where the output is only read`);
  if (add) return [{ at, text: data ? "rtk proxy " : "rtk " }];
  if (!data || raw || RTK_ONLY.test(tail)) return [];
  if (/^\s+-/.test(tail)) unsafe("an rtk option before a command whose output goes to a pipe, a file or $(...)");
  return [{ at: at + 3, text: " proxy" }];
};
const applyEdits = (src, edits) =>
  edits.sort((a, b) => b.at - a.at).reduce((out, { at, text = "", del = 0 }) => out.slice(0, at) + text + out.slice(at + del), src);

const BUILTINS = new Set(": . [ alias bg break cd continue declare disown echo exit export false fg for getopts hash help jobs kill let local popd printf pushd pwd read readonly return set shift shopt source test times true type typeset ulimit umask unalias unset wait".split(" "));
const OPENERS = new Set("if then elif else while until do ! { time".split(" ")); // the next word is a command
const CLOSERS = new Set("fi done esac }".split(" "));
const NEVER = new Set("case select function coproc eval exec command builtin trap [[".split(" ")); // run text this scanner cannot see

// Walks bash text once. Returns every simple command that is not a builtin: `{ at, add, end, vars, data, bad }`. add = needs
// the prefix, data = a program gets its output, bad = why it must not be rewritten.
export const scanBash = (src) => {
  const cmds = [], heredocs = [];
  let i = 0, subst = 0;
  const noExpansion = (text) => { if (/\$\(|`/.test(text)) unsafe("a command inside an expansion or heredoc"); };

  const dollar = () => { // i at `$`
    if (src[i + 1] === "{" || src.startsWith("$((", i)) {
      const close = src[i + 1] === "{" ? "}" : "))", e = src.indexOf(close, i);
      if (e < 0) unsafe("an unterminated expansion");
      noExpansion(src.slice(i + 2, e));
      i = e + close.length;
    } else if (src[i + 1] === "(") { i += 2; subst++; list(")"); subst--; }
    else i++;
  };

  const dq = () => {
    for (i++; src[i] !== '"';) {
      if (i >= src.length) unsafe("an unterminated quote");
      if (src[i] === "\\") i += 2;
      else if (src[i] === "`") unsafe("backtick command substitution");
      else if (src[i] === "$") dollar();
      else i++;
    }
    i++;
  };

  const word = () => {
    const s = i;
    while (i < src.length && !/[\s;&|()<>]/.test(src[i])) {
      if (src[i] === "\\") i += 2;
      else if (src[i] === "'") { i = src.indexOf("'", i + 1) + 1; if (!i) unsafe("an unterminated quote"); }
      else if (src[i] === '"') dq();
      else if (src[i] === "`") unsafe("backtick command substitution");
      else if (src.startsWith("$'", i)) unsafe("$'...' quoting");
      else if (src[i] === "$") dollar();
      else i++;
    }
    return src.slice(s, i);
  };

  const redirect = (fd) => { // true when stdout goes to a file
    const op = /^(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||[<>])/.exec(src.slice(i, i + 3))[0];
    i += op.length;
    if (src[i] === "(") unsafe("process substitution");
    while (src[i] === " " || src[i] === "\t") i++;
    const w = word();
    if (op === "<<" || op === "<<-") heredocs.push({ tag: w.replace(/["'\\]/g, ""), literal: /["'\\]/.test(w), dash: op === "<<-" });
    if (w === "/dev/null" || !(op[0] === ">" || op[0] === "&")) return false;
    return op[0] === "&" || ((fd === "" || fd === "1") && !(op === ">&" && /^(?:\d+|-)$/.test(w)));
  };

  const bodies = () => { // i just past a newline
    for (const h of heredocs.splice(0)) {
      for (;;) {
        if (i >= src.length) unsafe("an unterminated heredoc");
        const e = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
        const line = src.slice(i, e).replace(/\r$/, "");
        i = Math.min(e + 1, src.length);
        if ((h.dash ? line.replace(/^\t+/, "") : line) === h.tag) break;
        if (!h.literal) noExpansion(line);
      }
    }
  };

  const list = (close) => {
    let atCmd = true, cur = null, vars = "", fd = "", toFile = false;
    const groups = []; // cmds.length at each open { if for while until; cur = { from } is a group that just closed
    const stop = () => { if (cur) cur.end = i; cur = null; vars = ""; toFile = false; };
    const markData = () => { for (const c of cur?.from === undefined ? [cur ?? {}] : cmds.slice(cur.from)) c.data = true; };
    for (;;) {
      if (src.startsWith("\\\n", i)) { i += 2; continue; }
      if (i >= src.length) {
        if (close) unsafe("an unterminated $( or (");
        stop();
        return;
      }
      const c = src[i];
      if (c === " " || c === "\t" || c === "\r") i++;
      else if (c === "\n") { stop(); i++; bodies(); atCmd = true; }
      else if (c === "#") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; }
      else if (c === ";" || c === "|" || (c === "&" && src[i + 1] !== ">")) {
        if (c === "|" && src[i + 1] !== "|") markData();
        stop();
        i += src[i + 1] === c || (c === "|" && src[i + 1] === "&") ? 2 : 1;
        atCmd = true;
      }
      else if (c === "<" || c === ">" || c === "&") { if (redirect(fd)) { toFile = true; markData(); } fd = ""; }
      else if (c === ")") { if (!close) unsafe("an unbalanced )"); stop(); i++; return; }
      else if (c === "(") {
        if (!atCmd || src[i + 1] === "(") unsafe("arithmetic, a function or a C-style for");
        i++;
        const from = cmds.length;
        list(")");
        atCmd = false;
        cur = { from };
        if (toFile) markData();
      } else {
        const at = i, w = word();
        fd = /^\d+$/.test(w) && /[<>]/.test(src[i] ?? "") ? w : "";
        if (w.startsWith("RTK_DISABLED=")) unsafe("RTK_DISABLED");
        if (!atCmd || fd) continue;
        if (/^[A-Za-z_]\w*\+?=/.test(w)) { if (src[i] === "(") unsafe("an array assignment"); vars += `${w} `; continue; }
        if (/^(?:\{|if|for|while|until)$/.test(w)) groups.push(cmds.length);
        if (OPENERS.has(w)) continue;
        atCmd = false;
        if (CLOSERS.has(w)) { cur = { from: groups.pop() ?? 0 }; continue; }
        if (BUILTINS.has(w)) continue;
        if (NEVER.has(w) || src[i] === "(") unsafe(`\`${w}\``);
        const add = w !== "rtk", bad = !add ? "" : scriptPath(w) ? SCRIPT_HINT : subst ? "an unprefixed command inside $(...)" : "";
        cur = { at, add, end: src.length, vars, data: subst > 0 || toFile, bad };
        cmds.push(cur);
      }
    }
  };

  list("");
  if (heredocs.length) unsafe("an unterminated heredoc");
  return cmds;
};

export const rewriteBash = (src) => applyEdits(src, scanBash(src).flatMap((c) => {
  if (c.bad) unsafe(c.bad);
  const tail = src.slice(c.at + (c.add ? 0 : 3), c.end), edits = prefix(c, tail);
  const env = envFor(RAW_RTK.test(tail) && !c.add ? tail.replace(/^.*?\sproxy\b/s, "") : tail, c.vars);
  if (!env) return edits;
  return c.add ? [{ at: c.at, text: env + edits[0].text }] : [...edits, { at: c.at, text: env }];
}));

// Run in-process, so no process to route: aliases, control flow, `Verb-Noun` cmdlets. Lower-case only, as PowerShell is not case-sensitive.
const PS_LOCAL = new Set("cd sl ls dir gci pwd gl echo write cat gc type cp copy cpi mv move mi rm del erase ri mkdir md sleep select where sort measure foreach % ? ft fl if elseif else for while do until switch try catch finally function filter param return throw exit break continue".split(" "));
// ponytail: PascalCase only, so a lower-case cmdlet gets the prefix and fails loud, while `pre-commit` stays a native tool.
const PS_CMDLET = /^[A-Z][A-Za-z]+-[A-Z][A-Za-z]+$/;
const PS_NEVER = new Set("iex icm saps start ii & . invoke-expression invoke-command start-process invoke-item".split(" ")); // run text or a process this scanner cannot see

const PS_STATEMENT = new Set("if elseif else for foreach while do until switch try catch finally".split(" ")); // their { } prints like the code around it

// Returns every command that starts a process: `{ at, add, data, bad }` as scanBash, and `del` for `rtk ls` (drop the prefix).
export const scanPs = (src) => {
  if (/[‘’‚‛“”„]/.test(src)) unsafe("smart quotes");
  const cmds = [];
  let i = 0;

  const quote = () => {
    if (src[i] === "@") { // here-string closes at `'@` / `"@` on its own line
      const q = src[i + 1], e = src.indexOf(`\n${q}@`, i);
      if (e < 0) unsafe("an unterminated here-string");
      if (q === '"' && src.slice(i, e).includes("$(")) unsafe("a command inside a here-string");
      i = e + 3;
      return;
    }
    const q = src[i++];
    for (;;) {
      if (i >= src.length) unsafe("an unterminated quote");
      if (q === '"' && src[i] === "`") i += 2;
      else if (q === '"' && src.startsWith("$(", i)) { i += 2; list(")", true); }
      else if (src[i] !== q) i++;
      else if (src[i + 1] === q) i += 2;
      else { i++; return; }
    }
  };

  const list = (close, nested) => { // nested = a program or a variable gets the output of this block
    let atCmd = true, assign = false, toVar = false, cur = null, head = "";
    for (;;) {
      if (i >= src.length) {
        if (close) unsafe("an unterminated block");
        return;
      }
      const c = src[i], two = src.slice(i, i + 2);
      if (c === " " || c === "\t" || c === "\r") i++;
      else if (c === "\n" || c === ";" || c === "|" || two === "&&") {
        if (c === "|" && two !== "||" && cur) cur.data = true;
        i += two === "||" || two === "&&" ? 2 : 1;
        atCmd = true; toVar = false; cur = null;
      }
      else if (two === "<#") { const e = src.indexOf("#>", i); if (e < 0) unsafe("an unterminated comment"); i = e + 2; }
      else if (c === "#") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; }
      else if (two === "${") { const e = src.indexOf("}", i); if (e < 0) unsafe("an unterminated variable"); i = e + 1; }
      else if (c === "}" || c === ")") { if (c !== close) unsafe(`an unbalanced ${c}`); i++; return; }
      else if (c === "{" || c === "(" || two === "$(" || two === "@(" || two === "@{") {
        i += c === "{" || c === "(" ? 1 : 2;
        list(two.endsWith("{") || c === "{" ? "}" : ")", c === "{" && PS_STATEMENT.has(head) ? nested : true);
        atCmd = false;
      }
      else if (c === "'" || c === '"' || two === "@'" || two === '@"') { quote(); atCmd = false; }
      else {
        const at = i;
        while (i < src.length && !/[\s;|(){}'"]/.test(src[i]) && !src.startsWith("&&", i)) i += src[i] === "`" ? 2 : 1;
        const w = src.slice(at, i), low = w.toLowerCase();
        if (low.startsWith("$env:rtk_disabled")) unsafe("RTK_DISABLED");
        if (assign && /^[+-]?=$/.test(w)) { assign = false; atCmd = true; toVar = true; continue; }
        if (!atCmd) { if (cur && /^[1*]?>/.test(w)) cur.data = true; continue; }
        atCmd = false;
        assign = w[0] === "$";
        head = low;
        const data = nested || toVar;
        if (w === "rtk") {
          cmds.push(cur = { at, add: false, data, del: /^ ls\b/.test(src.slice(i, i + 4)) ? 4 : 0 });
          continue;
        }
        if (PS_NEVER.has(low)) unsafe(`\`${w}\``);
        if (/^[$[\d@-]/.test(w) || w.includes("=") || PS_LOCAL.has(low) || PS_CMDLET.test(w)) continue;
        cmds.push(cur = { at, add: true, data, bad: scriptPath(w) ? SCRIPT_HINT : close ? "an unprefixed command inside { }, ( ) or $( )" : "" });
      }
    }
  };

  list("", false);
  return cmds;
};

export const rewritePs = (src) => applyEdits(src, scanPs(src).flatMap((c) => {
  if (c.bad) unsafe(c.bad);
  return c.del ? [c] : prefix(c, src.slice(c.at + (c.add ? 0 : 3)));
}));

// The command without its rtk prefixes, at command starts only: quotes and heredocs stay. A shape the scanners refuse, and
// rtk's own subcommands, come back unchanged.
export const unrtk = (cmd, ps = false) => {
  try {
    return applyEdits(cmd, (ps ? scanPs : scanBash)(cmd).filter((c) => !c.add && !RTK_ONLY.test(cmd.slice(c.at + 3, c.end)))
      .map(({ at }) => ({ at, del: /^rtk\s+(?:proxy\s+)?/.exec(cmd.slice(at))?.[0].length ?? 0 })));
  } catch (e) { if (e instanceof Unsafe) return cmd; throw e; }
};

const deny = (why) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
  permissionDecisionReason: `rtk-hook blocked this command: ${why}. Prefix each command with rtk yourself, e.g. \`cd x && rtk git status\`. Never run it raw. The hook adds \`rtk proxy\` itself where a program reads the output.` } });

// Request + rtk's hook stdout -> our stdout. rtk's deny and ask stand; a command that needs no change keeps rtk's output as is.
export const decide = (input, rtkOut) => {
  const req = JSON.parse(input);
  const j = rtkOut.trim() ? JSON.parse(rtkOut) : {};
  if (j.hookSpecificOutput?.permissionDecision === "deny") return rtkOut;
  const own = req.tool_input?.command, ps = req.tool_name === "PowerShell";
  if (typeof own !== "string" || !own.trim()) return rtkOut;
  let command, given;
  try {
    // rtk's own rewrite may swap a tool for a filtered one (cat -> rtk read), so it is ignored when a program reads any output.
    given = (ps ? scanPs : scanBash)(own).some((c) => c.data) ? own : j.hookSpecificOutput?.updatedInput?.command ?? own;
    command = (ps ? rewritePs : rewriteBash)(given);
  } catch (e) { if (e instanceof Unsafe) return deny(`this shell shape has ${e.message}`); throw e; }
  const { updatedInput, ...rest } = j.hookSpecificOutput ?? {};
  if (command === (updatedInput?.command ?? own)) return rtkOut;
  if (command === own && !rest.permissionDecision) return "";
  return JSON.stringify({ ...j, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecisionReason: "RTK auto-rewrite", ...rest, updatedInput: { ...req.tool_input, ...updatedInput, command } } });
};

if (process.argv[2] === "--test") {
  const eq = (a, b) => { if (a !== b) throw new Error(`\n got: ${a}\nwant: ${b}`); };
  // Every rewrite must be stable on a second pass, or each such call reaches Claude Code as changed input.
  const stable = (fn) => (c) => { const r = fn(c); eq(fn(r), r); return r; };
  const rb = stable(rewriteBash), rp = stable(rewritePs);
  const same = (c) => eq(rb(c), c);
  const blocked = (fn, c) => { try { fn(c); } catch (e) { if (e instanceof Unsafe) return; throw e; } throw new Error(`not denied: ${c}`); };
  // simple, chain, pipe: every segment gets its own prefix
  eq(rb("whoami"), "rtk whoami");
  eq(rb("cd x && whoami"), "cd x && rtk whoami");
  eq(rb("whoami; hostname || uname"), "rtk whoami; rtk hostname || rtk uname");
  eq(rb("ls | wc -l"), "rtk proxy ls | rtk wc -l");
  eq(rb("whoami 2>&1 | head -1 &"), "rtk proxy whoami 2>&1 | rtk head -1 &");
  eq(rb("whoami &> f; hostname"), "rtk proxy whoami &> f; rtk hostname");
  eq(rb("whoami # a && b"), "rtk whoami # a && b");
  eq(rb("whoami \\\n  && hostname"), "rtk whoami \\\n  && rtk hostname");
  eq(rb("2>/dev/null whoami"), "2>/dev/null rtk whoami");
  eq(rb("(cd x && whoami)"), "(cd x && rtk whoami)");
  eq(rb("{ whoami; } > f"), "{ rtk proxy whoami; } > f");
  // a program reads the output: exact bytes through `rtk proxy`, for a prefix the model wrote too
  eq(rb("find logs -name config.json | xargs rm -f"), "rtk proxy find logs -name config.json | rtk xargs rm -f");
  eq(rb("git show HEAD:a.ts > a.ts"), "rtk proxy git show HEAD:a.ts > a.ts");
  eq(rb("rtk git show HEAD:a.ts >> a.ts"), "rtk proxy git show HEAD:a.ts >> a.ts");
  eq(rb("> a.ts git show HEAD:a.ts"), "> a.ts rtk proxy git show HEAD:a.ts");
  eq(rb("git show x 1> f; git show y >| g"), "rtk proxy git show x 1> f; rtk proxy git show y >| g");
  eq(rb("git diff | git apply -R"), "rtk proxy git diff | rtk git apply -R");
  eq(rb("rtk git status --porcelain | while read -r a b; do whoami; done"), "rtk proxy git status --porcelain | while read -r a b; do rtk whoami; done");
  eq(rb("X=$(rtk git show HEAD:a.ts)"), "X=$(rtk proxy git show HEAD:a.ts)");
  eq(rb("(cd x && git diff) > p; git status"), "(cd x && rtk proxy git diff) > p; rtk git status");
  eq(rb("for f in a b; do git show $f; done | sort"), "for f in a b; do rtk proxy git show $f; done | rtk sort");
  eq(rb("if whoami; then { git diff; git log; } | cat; fi; uname"), "if rtk whoami; then { rtk proxy git diff; rtk proxy git log; } | rtk cat; fi; rtk uname");
  same("rtk proxy git show x > f");
  same("rtk read x | rtk head -1"); // rtk's own subcommand: nothing to proxy
  same("rtk --version > f");
  // ... and not when it is only shown
  for (const c of ["rtk git status 2>/dev/null", "rtk git status 2>&1", "rtk git status >&2", "rtk git status > /dev/null", "rtk git status || rtk whoami", "rtk grep x < f"]) same(c);
  eq(rb("if whoami; then hostname; else uname; fi"), "if rtk whoami; then rtk hostname; else rtk uname; fi");
  eq(rb("for f in a b; do whoami $f; done"), "for f in a b; do rtk whoami $f; done");
  eq(rb("while read -r l; do whoami; done < f"), "while read -r l; do rtk whoami; done < f");
  // heredocs and quotes stay untouched
  eq(rb("cat <<'E'\na && b\nE"), "rtk cat <<'E'\na && b\nE");
  eq(rb("cat <<E\na; b\nE\nwhoami"), "rtk cat <<E\na; b\nE\nrtk whoami");
  eq(rb("cat <<-E\n\ta\n\tE\nwhoami"), "rtk cat <<-E\n\ta\n\tE\nrtk whoami");
  same("echo 'a && b'");
  same("echo \"a && b; c | d\"");
  same("echo \"x; rtk grep 'y{2}' f\"");
  eq(rb("node -e \"a && b; c\""), "rtk node -e \"a && b; c\"");
  eq(rb("\"$BASH\" -c 'whoami && hostname'"), "rtk \"$BASH\" -c 'whoami && hostname'");
  // already prefixed, env-var prefix, builtins
  same("rtk git status");
  same("rtk git status && rtk proxy ls | rtk head -1");
  same("cd x; export A=1; echo hi; true");
  eq(rb("FOO=1 whoami"), "FOO=1 rtk whoami");
  same("FOO=1 rtk git status");
  same("FOO=1");
  same("X=$(rtk proxy git rev-parse HEAD); echo \"$(rtk proxy whoami)\"");
  same("rtk git commit -m \"$(rtk proxy cat <<'E'\nmsg && x\nE\n)\"");
  same("echo $((1 << 2)) ${A:-b}");
  // MSYS scoping
  eq(rb("rtk grep -cE 'fo{1,2}$' f"), `${NOGLOB}rtk grep -cE 'fo{1,2}$' f`);
  eq(rb("cd x && rtk find . -name '*.ts'"), `cd x && ${NOGLOB}rtk find . -name '*.ts'`);
  eq(rb("rtk git status; rtk grep 'a*' | rtk grep 'b?'"), `rtk git status; ${NOGLOB}rtk proxy grep 'a*' | ${NOGLOB}rtk grep 'b?'`);
  eq(rb("for f in *; do rtk grep 'x{2}' $f; done"), `for f in *; do ${NOGLOB}rtk grep 'x{2}' $f; done`);
  eq(rb("tar czf x 'a*'"), `${NOGLOB}rtk tar czf x 'a*'`);
  same("rtk git log --grep 'a*'");
  same("rtk cargo test 'a*'");
  same("rtk grep x f");
  same(`rtk grep -c '"k{2}"' f`);
  same(`rtk grep -c "say \\"x{2}\\"" f`);
  eq(rb(`cd "a b" && rtk grep -c 'x{2}' f`), `cd "a b" && ${NOGLOB}rtk grep -c 'x{2}' f`);
  eq(rb(`rtk grep -c '"k{2}"' f; rtk grep -c 'x{2}' f`), `rtk grep -c '"k{2}"' f; ${NOGLOB}rtk grep -c 'x{2}' f`);
  eq(rb("sed -n '/foo/p' f"), `${NOPATHCONV}rtk sed -n '/foo/p' f`);
  eq(rb("rtk grep -c '/usr/bin' f"), `${NOPATHCONV}rtk grep -c '/usr/bin' f`);
  eq(rb("rtk grep -c '/u*' f"), `${NOGLOB}${NOPATHCONV}rtk grep -c '/u*' f`);
  same("rtk read /tmp/x");
  same("rtk find /tmp -maxdepth 1");
  // shapes the scanner will not rewrite: denied, never raw
  for (const c of ["echo $(whoami)", "echo \"$(whoami)\"", "echo `whoami`", "eval \"git status\"", "exec whoami", "command whoami",
    "case x in a) whoami;; esac", "f() { whoami; }", "function f { whoami; }", "diff <(a) <(b)", "cat <<E\n$(whoami)\nE", "cat <<E",
    "cat <<E\nnever closed", "echo 'x", "echo \"x", "arr=(a b)", "[[ a && b ]]", "(( 1 + 1 ))", "for ((i=0;i<2;i++)); do whoami; done",
    "echo ${A:-$(whoami)}", "echo $'a'", "whoami)", "./run.sh", "tests/x.sh a", "node_modules/.bin/tsc", "cd x && ./run.sh",
    "rtk proxy git status", "rtk run 'whoami'", "rtk -v run 'whoami'", "cd x && rtk proxy whoami", "RTK_DISABLED=1 whoami",
    "RTK_DISABLED=1 rtk git status", "export RTK_DISABLED=1"]) blocked(rewriteBash, c);
  same("rtk git commit -m \"never use rtk proxy, set RTK_DISABLED=1 or ./run.sh\"");
  same("rtk test cargo nextest run");
  same("rtk bash ./run.sh");
  same("rtk grep proxy f");
  eq(rb("\"C:/Program Files/Git/bin/bash.exe\" -c 'whoami'"), "rtk \"C:/Program Files/Git/bin/bash.exe\" -c 'whoami'");
  eq(rb("C:/tools/x.EXE a"), "rtk C:/tools/x.EXE a");
  same(`${NOGLOB}${NOPATHCONV}rtk grep -c '/u*' f`);
  // PowerShell
  eq(rp("whoami"), "rtk whoami");
  eq(rp("cd x; whoami | Select-Object Name"), "cd x; rtk proxy whoami | Select-Object Name");
  eq(rp("node -e \"a; b\""), "rtk node -e \"a; b\"");
  eq(rp("$x = whoami"), "$x = rtk proxy whoami");
  eq(rp("git show x > f; git status"), "rtk proxy git show x > f; rtk git status");
  eq(rp("rtk git log | % { rtk git show $_ }"), "rtk proxy git log | % { rtk proxy git show $_ }");
  eq(rp("Remove-Item (rtk git ls-files x)"), "Remove-Item (rtk proxy git ls-files x)");
  eq(rp("rtk ls | Select-Object Name"), "ls | Select-Object Name");
  eq(rp("cd x; rtk ls; rtk git status"), "cd x; ls; rtk git status");
  eq(rp("pre-commit run"), "rtk pre-commit run");
  for (const c of ["Get-ChildItem | ForEach-Object { $_.Name }", "if (Test-Path x) { rtk git status }", "echo 'it''s; x'", "echo \"a; rtk ls\"",
    "@'\na; b\n'@ | rtk cat", "$env:A = 1; rtk whoami", "rtk git status 2>&1"]) eq(rp(c), c);
  for (const c of ["if (Test-Path x) { git status }", "iex \"git status\"", "& \"C:\\x.exe\" a", "Start-Process git", "echo $(whoami)", "echo \"$(whoami)\"",
    "echo ‘a’", "echo 'x", "{ whoami", ".\\x.ps1", "tools/x", "rtk proxy whoami", "rtk run 'whoami'", "$env:RTK_DISABLED = 1"]) blocked(rewritePs, c);
  eq(rp("C:\\tools\\x.exe a"), "rtk C:\\tools\\x.exe a");
  // decide: Bash, Monitor, PowerShell, rtk's rewrite and decisions
  const req = (tool, command) => JSON.stringify({ tool_name: tool, tool_input: { command, timeout: 5 } });
  const rw = (command, extra = {}) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecisionReason: "RTK auto-rewrite", updatedInput: { command, timeout: 5 }, ...extra } });
  const ui = (out) => JSON.parse(out).hookSpecificOutput.updatedInput;
  const run = (tool, command, rtkOut = "") => ui(decide(req(tool, command), rtkOut)).command;
  eq(run("Bash", "whoami"), "rtk whoami");
  eq(ui(decide(req("Bash", "whoami"), "")).timeout, 5);
  eq(run("Bash", "git status && whoami", rw("rtk git status && whoami")), "rtk git status && rtk whoami");
  eq(run("Bash", "grep 'x{2}' f", rw("rtk grep 'x{2}' f")), `${NOGLOB}rtk grep 'x{2}' f`);
  eq(run("Monitor", "tail -f x"), "rtk tail -f x");
  eq(run("Bash", "cat a > b && git status", rw("rtk read a > b && rtk git status")), "rtk proxy cat a > b && rtk git status");
  eq(decide(req("Bash", "rtk proxy cat a > b"), rw("rtk read a > b")), "");
  eq(run("PowerShell", "cd x; ls; git status", rw("cd x; rtk ls; rtk git status")), "cd x; ls; rtk git status");
  eq(run("PowerShell", "whoami"), "rtk whoami");
  eq(decide(req("Bash", "rtk git status"), ""), "");
  eq(decide(req("Bash", "git status"), rw("rtk git status")), rw("rtk git status"));
  eq(decide(req("Bash", "  "), ""), "");
  eq(JSON.parse(decide(req("Bash", "whoami"), rw("whoami", { permissionDecision: "ask" }))).hookSpecificOutput.permissionDecision, "ask");
  eq(run("Bash", "whoami", rw("whoami", { permissionDecision: "ask" })), "rtk whoami");
  eq(decide(req("Bash", "x"), rw("x", { permissionDecision: "deny" })), rw("x", { permissionDecision: "deny" }));
  const denied = JSON.parse(decide(req("Bash", "eval x"), "")).hookSpecificOutput;
  eq(denied.permissionDecision, "deny");
  eq(denied.updatedInput, undefined);
  eq(denied.permissionDecisionReason.includes("Prefix each command with rtk"), true);
  eq(JSON.parse(decide(req("PowerShell", "iex x"), "")).hookSpecificOutput.permissionDecision, "deny");
  eq(unrtk("rtk git status && rtk grep -n x f | rtk head -1"), "git status && grep -n x f | head -1");
  eq(unrtk("X=$(rtk git rev-parse HEAD); echo rtk x"), "X=$(git rev-parse HEAD); echo rtk x");
  eq(unrtk("rtk proxy git show x > f; ./run.sh"), "git show x > f; ./run.sh");
  for (const c of ["rtk cat > n.md <<'E'\nrtk git status\nE", "rtk git commit -m \"docs: prefix (rtk git status)\""]) eq(unrtk(c), c.slice(4)); // quoted text stays
  eq(unrtk("rtk read x"), "rtk read x");
  eq(unrtk("cd x; rtk git status", true), "cd x; git status");
  console.log("rtk-hook: ok");
  process.exit(0);
}

const self = fileURLToPath(import.meta.url).toLowerCase();
// Importable: the hook runs only when node is started on this file.
if (process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === self) { // realpath: node resolves links in import.meta.url
  const input = readFileSync(0, "utf8");
  // The user-level copy defers to a project copy, so a project with its own hook is governed by it alone.
  const projectCopy = process.env.CLAUDE_PROJECT_DIR && resolve(process.env.CLAUDE_PROJECT_DIR, ".claude/hooks/rtk-hook.mjs");
  if (projectCopy && existsSync(projectCopy) && projectCopy.toLowerCase() !== self) process.exit(0);
  const rtk = spawnSync("rtk", ["hook", "claude"], { input, encoding: "utf8", shell: false, env: { ...process.env, RTK_SUPPRESS_HOOK_WARNING: "1" } });
  let out;
  try {
    if (rtk.error?.code === "ENOENT") { // not installed; every other rtk failure still denies
      const { tool_input: ti, tool_name } = JSON.parse(input), command = typeof ti?.command === "string" ? unrtk(ti.command, tool_name === "PowerShell") : undefined;
      if (command !== ti?.command) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...ti, command } } }));
      process.exit(0);
    }
    if (rtk.error || rtk.status !== 0) throw new Error(`rtk hook failed (${rtk.error?.code ?? rtk.status})`);
    out = decide(input, rtk.stdout || "");
    // Claude Code matches permission rules against the rewritten text, so `Bash(git push:*)` would miss `rtk git push`.
    // `rtk rewrite` reads the same rules and exits 2 when the plain command hits a deny rule.
    const { tool_input: ti, tool_name } = JSON.parse(input);
    if (typeof ti?.command === "string" && spawnSync("rtk", ["rewrite", unrtk(ti.command, tool_name === "PowerShell")], { shell: false }).status === 2)
      out = deny("it matches a deny rule in your permission settings");
  } catch (e) { out = deny(`${e.message}. Fix rtk first`); } // fail closed: a broken hook must not run the command raw
  process.stdout.write(out);
  process.exit(0);
}
