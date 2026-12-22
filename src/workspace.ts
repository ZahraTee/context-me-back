import { getQuickJS } from "quickjs-emscripten";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { readFileSync, readdirSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";

const valid = (s: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(s);
export async function evaluate(files: Record<string, string>, code: string) {
  const vm = (await getQuickJS()).newContext();
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(512 * 1024);
    const deadline = Date.now() + 1500;
    vm.runtime.setInterruptHandler(() => Date.now() > deadline);
    vm.runtime.setModuleLoader((name) => {
      const key = name.replace(/^\.\//, "");
      if (!Object.hasOwn(files, key)) throw Error("Module unavailable");
      return files[key];
    });
    function run(src: string, module = false) {
      const res = vm.evalCode(src, "main.mjs", {
        type: module ? "module" : "global",
      });
      if (res.error) {
        const err = vm.dump(res.error);
        res.error.dispose();
        throw Error(String(err?.message ?? err).slice(0, 500));
      }
      try {
        return vm.getString(res.value);
      } finally {
        res.value.dispose();
      }
    }
    run(
      `globalThis.files=JSON.parse(${JSON.stringify(JSON.stringify(files))});globalThis.output=[];globalThis.print=(...args)=>output.push(args.map(x=>typeof x==="string"?x:JSON.stringify(x)).join(" "));globalThis.console={log:print};"ok"`,
    );
    run(code, true);
    return JSON.parse(run("JSON.stringify({files,output})")) as {
      files: Record<string, string>;
      output: string[];
    };
  } finally {
    vm.dispose();
  }
}
export function workspace(
  cwd: string,
  record?: (name: string, before: string | null, after: string) => void,
  applyTranscript?: (raw: string) => string | undefined,
) {
  return defineTool({
    name: "workspace",
    label: "Workspace",
    description:
      "Execute synchronous JavaScript (ES module). Global files maps filenames to text. Read files[name], assign files[name] to write, use print(value) for output. Flat filenames only. Import local modules by relative path. No Node, shell or network. Files persist. JS variables do not.",
    parameters: Type.Object({
      code: Type.String(),
      done: Type.Optional(
        Type.Boolean({
          description:
            "Set true to end this stage immediately after successful execution and receive the next message.",
        }),
      ),
    }),
    async execute(_, args) {
      const files = Object.fromEntries(
        readdirSync(cwd)
          .filter((name) => valid(name) && lstatSync(join(cwd, name)).isFile())
          .map((name) => [name, readFileSync(join(cwd, name), "utf8")]),
      );
      const result = await evaluate(files, args.code);
      if (
        !Array.isArray(result.output) ||
        !result.output.every((v) => typeof v === "string") ||
        Buffer.byteLength(JSON.stringify(result.files)) > 2_000_000
      )
        throw Error("Invalid workspace or size");
      for (const [name, text] of Object.entries(result.files)) {
        if (
          !valid(name) ||
          (applyTranscript &&
            /^transcript\.json(?:\.tmp)?$/i.test(name) &&
            name !== "transcript.json") ||
          typeof text !== "string"
        )
          throw Error("Invalid file");
      }
      for (const [name, text] of Object.entries(result.files)) {
        if (applyTranscript && name === "transcript.json") continue;
        if (files[name] !== text) {
          writeFileSync(join(cwd, name), text);
          if (!/^(auth\.json|current\.txt|transcript\.json)$/i.test(name))
            record?.(
              name,
              Object.hasOwn(files, name) ? files[name] : null,
              text,
            );
        }
      }
      // Keep successful archive writes even if the transcript edit fails.
      // Pi continues the same stage unless every tool result terminates.
      if (
        applyTranscript &&
        result.files["transcript.json"] !== files["transcript.json"]
      ) {
        const diagnostic = applyTranscript(
          result.files["transcript.json"] ?? "",
        );
        if (diagnostic)
          return {
            content: [{ type: "text", text: diagnostic }],
            details: {},
            isError: true,
            terminate: false,
          };
      }
      return {
        content: [
          {
            type: "text",
            text: result.output.join("\n").slice(0, 10000) || "OK",
          },
        ],
        details: {},
        terminate: args.done === true,
      };
    },
  });
}
