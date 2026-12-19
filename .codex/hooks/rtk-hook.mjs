// Codex PreToolUse hook: the rtk rule of .claude/hooks/rtk-hook.mjs, through that file's own `decide`.
// Codex takes a rewritten command only together with permissionDecision "allow", and its docs do not say whether
// "allow" skips the approval prompt. So this hook never rewrites: it blocks and names the command to run instead.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
// Not "--test": importing the Claude hook with that flag runs its own test and exits.
import { decide, unrtk } from "../../.claude/hooks/rtk-hook.mjs";

const deny = (why) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });

// Codex names every shell "Bash"; on Windows it runs PowerShell, which has its own scanner.
export const toClaude = (input, platform) => ({ ...JSON.parse(input), tool_name: platform === "win32" ? "PowerShell" : "Bash" });

export const answer = (req, rtkOut) => {
  const h = (JSON.parse(decide(JSON.stringify(req), rtkOut) || "{}")).hookSpecificOutput;
  if (h?.permissionDecision === "deny") return deny(h.permissionDecisionReason);
  const next = h?.updatedInput?.command;
  return typeof next === "string" && next !== req.tool_input?.command ? deny(`Every command goes through rtk. Run this instead: ${next}`) : "";
};

// Without rtk on PATH a plain command passes; a prefixed one would not start, so the plain form is named instead.
export const answerWithoutRtk = (req) => {
  const command = req.tool_input?.command, plain = typeof command === "string" ? unrtk(command, req.tool_name === "PowerShell") : command;
  return plain === command ? "" : deny(`rtk is not installed here. Run this instead: ${plain}`);
};

if (process.argv[2] === "--self-test") {
  const eq = (a, b) => { if (a !== b) throw new Error(`\n got: ${a}\nwant: ${b}`); };
  const run = (command, platform) => {
    const out = answer(toClaude(JSON.stringify({ tool_name: "Bash", tool_input: { command } }), platform), "");
    return out && JSON.parse(out).hookSpecificOutput;
  };
  eq(run("whoami", "linux").permissionDecision, "deny");
  eq(run("whoami", "linux").permissionDecisionReason.endsWith("Run this instead: rtk whoami"), true);
  eq(run("whoami", "linux").updatedInput, undefined);
  for (const p of ["linux", "win32"]) eq(run("rtk git status", p), "");
  eq(run("Get-ChildItem src | Select-Object Name", "win32"), ""); // cmdlets start no process
  eq(run("rtk proxy git status", "win32").permissionDecision, "deny");
  for (const p of ["linux", "win32"]) eq(run("rtk git show HEAD:a > a", p).permissionDecisionReason.endsWith("Run this instead: rtk proxy git show HEAD:a > a"), true);
  eq(answerWithoutRtk({ tool_input: { command: "git status" } }), "");
  eq(answerWithoutRtk({ tool_input: { command: "rtk git status" } }), deny("rtk is not installed here. Run this instead: git status"));
  console.log("codex rtk-hook: ok");
} else {
  let out;
  try {
    const req = toClaude(readFileSync(0, "utf8"), process.platform);
    const rtk = spawnSync("rtk", ["hook", "claude"], { input: JSON.stringify(req), encoding: "utf8", env: { ...process.env, RTK_SUPPRESS_HOOK_WARNING: "1" } });
    const missing = rtk.error?.code === "ENOENT";
    if (!missing && (rtk.error || rtk.status !== 0)) throw new Error(`rtk hook failed (${rtk.error?.code ?? rtk.status})`);
    out = missing ? answerWithoutRtk(req) : answer(req, rtk.stdout || "");
  } catch (e) { out = deny(`${e.message}. Fix rtk first`); } // a broken rtk fails closed, like the Claude hook
  process.stdout.write(out);
}
