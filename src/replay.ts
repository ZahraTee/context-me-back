import { readFileSync } from "node:fs";
const [, , path, number] = process.argv;
if (!path) throw Error("Supply events.jsonl and optionally a request number");
for (const line of readFileSync(path, "utf8").trim().split("\n")) {
  const { kind, data } = JSON.parse(line);
  if (number) {
    if (kind === "request" && data.request === Number(number))
      console.log(JSON.stringify(data, null, 2));
  } else if (kind === "request") {
    console.log(
      `#${data.request} ${data.arm} | canonical messages ${data.history.length} | active before meter ${data.active.length - 1}`,
    );
  } else console.log(kind);
}
