// PreToolUse hook (Bash, Monitor, PowerShell): `rtk hook claude`, then a plain `rtk ` on every command it left bare
// (user rule: every command runs through rtk, always). The command runs in the tool's own shell, so `cd` and exit
// codes stay native. Never `rtk proxy` and never raw: a shape the scanners below cannot rewrite, or rtk itself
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
import { existsSync, readFileSync } from "node:fs";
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

const BUILTINS = new Set(": . [ alias bg break cd continue declare disown echo exit export false fg for getopts hash help jobs kill let local popd printf pushd pwd read readonly return set shift shopt source test times true type typeset ulimit umask unalias unset wait".split(" "));
const OPENERS = new Set("if then elif else while until do ! { time".split(" ")); // the next word is a command
const CLOSERS = new Set("fi done esac }".split(" "));
const NEVER = new Set("case select function coproc eval exec command builtin trap [[".split(" ")); // run text this scanner cannot see

// Walks bash text once. Returns every simple command that is not a builtin: `{ at, add, end, vars }`, add = needs the prefix.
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

  const redirect = () => {
    const op = /^(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||[<>])/.exec(src.slice(i, i + 3))[0];
    i += op.length;
    if (src[i] === "(") unsafe("process substitution");
    while (src[i] === " " || src[i] === "\t") i++;
    const w = word();
    if (op === "<<" || op === "<<-") heredocs.push({ tag: w.replace(/["'\\]/g, ""), literal: /["'\\]/.test(w), dash: op === "<<-" });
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
    let atCmd = true, cur = null, vars = "";
    const stop = () => { if (cur) cur.end = i; cur = null; vars = ""; };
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
        stop();
        i += src[i + 1] === c || (c === "|" && src[i + 1] === "&") ? 2 : 1;
        atCmd = true;
      }
      else if (c === "<" || c === ">" || c === "&") redirect();
      else if (c === ")") { if (!close) unsafe("an unbalanced )"); stop(); i++; return; }
      else if (c === "(") {
        if (!atCmd || src[i + 1] === "(") unsafe("arithmetic, a function or a C-style for");
        i++;
        list(")");
        atCmd = false;
      } else {
        const at = i, w = word();
        if (w.startsWith("RTK_DISABLED=")) unsafe("RTK_DISABLED");
        if (!atCmd || (/^\d+$/.test(w) && /[<>]/.test(src[i] ?? ""))) continue;
        if (/^[A-Za-z_]\w*\+?=/.test(w)) { if (src[i] === "(") unsafe("an array assignment"); vars += `${w} `; continue; }
        if (OPENERS.has(w)) continue;
        atCmd = false;
        if (CLOSERS.has(w) || BUILTINS.has(w)) continue;
        if (NEVER.has(w) || src[i] === "(") unsafe(`\`${w}\``);
        if (w === "rtk") { const raw = RAW_RTK.exec(src.slice(i))?.[1]; if (raw) unsafe(`\`rtk ${raw}\``); }
        else if (scriptPath(w)) unsafe(SCRIPT_HINT);
        else if (subst) unsafe("an unprefixed command inside $(...)");
        cur = { at, add: w !== "rtk", end: src.length, vars };
        cmds.push(cur);
      }
    }
  };

  list("");
  if (heredocs.length) unsafe("an unterminated heredoc");
  return cmds;
};

export const rewriteBash = (src) => {
  let out = src;
  for (const { at, add, end, vars } of scanBash(src).sort((a, b) => b.at - a.at)) {
    const seg = src.slice(at, end);
    out = out.slice(0, at) + envFor(add ? seg : seg.slice(3), vars) + (add ? "rtk " : "") + out.slice(at);
  }
  return out;
};

// Run in-process, so no process to route: aliases, control flow, `Verb-Noun` cmdlets. Lower-case only, as PowerShell is not case-sensitive.
const PS_LOCAL = new Set("cd sl ls dir gci pwd gl echo write cat gc type cp copy cpi mv move mi rm del erase ri mkdir md sleep select where sort measure foreach % ? ft fl if elseif else for while do until switch try catch finally function filter param return throw exit break continue".split(" "));
// ponytail: PascalCase only, so a lower-case cmdlet gets the prefix and fails loud, while `pre-commit` stays a native tool.
const PS_CMDLET = /^[A-Z][A-Za-z]+-[A-Z][A-Za-z]+$/;
const PS_NEVER = new Set("iex icm saps start ii & . invoke-expression invoke-command start-process invoke-item".split(" ")); // run text or a process this scanner cannot see

// Returns edits `{ at, add }` (insert the prefix) or `{ at, del }` (drop `rtk ` from `rtk ls`).
export const scanPs = (src) => {
  if (/[‘’‚‛“”„]/.test(src)) unsafe("smart quotes");
  const edits = [];
  let i = 0, depth = 0;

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
      else if (q === '"' && src.startsWith("$(", i)) { i += 2; depth++; list(")"); depth--; }
      else if (src[i] !== q) i++;
      else if (src[i + 1] === q) i += 2;
      else { i++; return; }
    }
  };

  const list = (close) => {
    let atCmd = true, assign = false;
    for (;;) {
      if (i >= src.length) {
        if (close) unsafe("an unterminated block");
        return;
      }
      const c = src[i], two = src.slice(i, i + 2);
      if (c === " " || c === "\t" || c === "\r") i++;
      else if (c === "\n" || c === ";" || c === "|" || two === "&&") { i += two === "||" || two === "&&" ? 2 : 1; atCmd = true; }
      else if (two === "<#") { const e = src.indexOf("#>", i); if (e < 0) unsafe("an unterminated comment"); i = e + 2; }
      else if (c === "#") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; }
      else if (two === "${") { const e = src.indexOf("}", i); if (e < 0) unsafe("an unterminated variable"); i = e + 1; }
      else if (c === "}" || c === ")") { if (c !== close) unsafe(`an unbalanced ${c}`); i++; return; }
      else if (c === "{" || c === "(" || two === "$(" || two === "@(" || two === "@{") {
        i += c === "{" || c === "(" ? 1 : 2;
        depth++;
        list(two.endsWith("{") || c === "{" ? "}" : ")");
        depth--;
        atCmd = false;
      }
      else if (c === "'" || c === '"' || two === "@'" || two === '@"') { quote(); atCmd = false; }
      else {
        const at = i;
        while (i < src.length && !/[\s;|(){}'"]/.test(src[i]) && !src.startsWith("&&", i)) i += src[i] === "`" ? 2 : 1;
        const w = src.slice(at, i), low = w.toLowerCase();
        if (low.startsWith("$env:rtk_disabled")) unsafe("RTK_DISABLED");
        if (assign && /^[+-]?=$/.test(w)) { assign = false; atCmd = true; continue; }
        if (!atCmd) continue;
        atCmd = false;
        assign = w[0] === "$";
        if (w === "rtk") {
          const raw = RAW_RTK.exec(src.slice(i))?.[1];
          if (raw) unsafe(`\`rtk ${raw}\``);
          if (/^ ls\b/.test(src.slice(i, i + 4))) edits.push({ at, del: 4 });
          continue;
        }
        if (PS_NEVER.has(low)) unsafe(`\`${w}\``);
        if (/^[$[\d@-]/.test(w) || w.includes("=") || PS_LOCAL.has(low) || PS_CMDLET.test(w)) continue;
        if (scriptPath(w)) unsafe(SCRIPT_HINT);
        if (depth) unsafe("an unprefixed command inside { }, ( ) or $( )");
        edits.push({ at, add: true });
      }
    }
  };

  list("");
  return edits;
};

export const rewritePs = (src) => {
  let out = src;
  for (const { at, add, del = 0 } of scanPs(src).sort((a, b) => b.at - a.at)) out = out.slice(0, at) + (add ? "rtk " : "") + out.slice(at + del);
  return out;
};

// No-rtk path: drop the `rtk ` prefix at each command start.
// ponytail: a regex, so "; rtk x" inside a quoted string is stripped too; the scanners above if that ever bites.
export const unrtk = (cmd) => cmd.replace(/(^|[\n;&|({=]|\b(?:do|then|else))(\s*)rtk (?:proxy )?/g, "$1$2");

const deny = (why) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
  permissionDecisionReason: `rtk-hook blocked this command: ${why}. Prefix each command with rtk yourself, e.g. \`cd x && rtk git status\`. Never run it raw and never use rtk proxy.` } });

// Request + rtk's hook stdout -> our stdout. rtk's deny and ask stand; a command that needs no change keeps rtk's output as is.
export const decide = (input, rtkOut) => {
  const req = JSON.parse(input);
  const j = rtkOut.trim() ? JSON.parse(rtkOut) : {};
  if (j.hookSpecificOutput?.permissionDecision === "deny") return rtkOut;
  const ui = j.hookSpecificOutput?.updatedInput ?? req.tool_input;
  if (typeof ui?.command !== "string" || !ui.command.trim()) return rtkOut;
  let command;
  try { command = (req.tool_name === "PowerShell" ? rewritePs : rewriteBash)(ui.command); }
  catch (e) { if (e instanceof Unsafe) return deny(`this shell shape has ${e.message}`); throw e; }
  if (command === ui.command) return rtkOut;
  return JSON.stringify({ ...j, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecisionReason: "RTK auto-rewrite", ...j.hookSpecificOutput, updatedInput: { ...ui, command } } });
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
  eq(rb("ls | wc -l"), "rtk ls | rtk wc -l");
  eq(rb("whoami 2>&1 | head -1 &"), "rtk whoami 2>&1 | rtk head -1 &");
  eq(rb("whoami &> f; hostname"), "rtk whoami &> f; rtk hostname");
  eq(rb("whoami # a && b"), "rtk whoami # a && b");
  eq(rb("whoami \\\n  && hostname"), "rtk whoami \\\n  && rtk hostname");
  eq(rb("2>/dev/null whoami"), "2>/dev/null rtk whoami");
  eq(rb("(cd x && whoami)"), "(cd x && rtk whoami)");
  eq(rb("{ whoami; } > f"), "{ rtk whoami; } > f");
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
  same("rtk git status && rtk ls | rtk head -1");
  same("cd x; export A=1; echo hi; true");
  eq(rb("FOO=1 whoami"), "FOO=1 rtk whoami");
  same("FOO=1 rtk git status");
  same("FOO=1");
  same("X=$(rtk git rev-parse HEAD); echo \"$(rtk whoami)\"");
  same("rtk git commit -m \"$(rtk cat <<'E'\nmsg && x\nE\n)\"");
  same("echo $((1 << 2)) ${A:-b}");
  // MSYS scoping
  eq(rb("rtk grep -cE 'fo{1,2}$' f"), `${NOGLOB}rtk grep -cE 'fo{1,2}$' f`);
  eq(rb("cd x && rtk find . -name '*.ts'"), `cd x && ${NOGLOB}rtk find . -name '*.ts'`);
  eq(rb("rtk git status; rtk grep 'a*' | rtk grep 'b?'"), `rtk git status; ${NOGLOB}rtk grep 'a*' | ${NOGLOB}rtk grep 'b?'`);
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
  eq(rp("cd x; whoami | Select-Object Name"), "cd x; rtk whoami | Select-Object Name");
  eq(rp("node -e \"a; b\""), "rtk node -e \"a; b\"");
  eq(rp("$x = whoami"), "$x = rtk whoami");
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
  console.log("rtk-hook: ok");
  process.exit(0);
}

const self = fileURLToPath(import.meta.url).toLowerCase();
// Importable: the hook runs only when node is started on this file.
if (resolve(process.argv[1] ?? "").toLowerCase() === self) {
  const input = readFileSync(0, "utf8");
  // The user-level copy defers to a project copy, so a project with its own hook is governed by it alone.
  const projectCopy = process.env.CLAUDE_PROJECT_DIR && resolve(process.env.CLAUDE_PROJECT_DIR, ".claude/hooks/rtk-hook.mjs");
  if (projectCopy && existsSync(projectCopy) && projectCopy.toLowerCase() !== self) process.exit(0);
  const rtk = spawnSync("rtk", ["hook", "claude"], { input, encoding: "utf8", shell: false, env: { ...process.env, RTK_SUPPRESS_HOOK_WARNING: "1" } });
  let out;
  try {
    if (rtk.error?.code === "ENOENT") { // not installed; every other rtk failure still denies
      const ti = JSON.parse(input).tool_input, command = typeof ti?.command === "string" ? unrtk(ti.command) : undefined;
      if (command !== ti?.command) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...ti, command } } }));
      process.exit(0);
    }
    if (rtk.error || rtk.status !== 0) throw new Error(`rtk hook failed (${rtk.error?.code ?? rtk.status})`);
    out = decide(input, rtk.stdout || "");
  } catch (e) { out = deny(`${e.message}. Fix rtk first`); } // fail closed: a broken hook must not run the command raw
  process.stdout.write(out);
  process.exit(0);
}
