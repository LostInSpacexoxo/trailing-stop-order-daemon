import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "trailing-pack-"));
const name = "trailing-stop-order-daemon";
const npm = (...args) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    encoding: "utf8",
  });
try {
  const [pack] = JSON.parse(
    npm("pack", "--json", "--ignore-scripts", "--pack-destination", dir),
  );
  assert.equal(pack.name, name);
  assert.equal(pack.version, "0.1.0");
  assert.ok(
    pack.files.every(
      ({ path }) =>
        path.startsWith("dist/") ||
        ["LICENSE", "README.md", "package.json"].includes(path),
    ),
  );
  writeFileSync(join(dir, "package.json"), '{"private":true}');
  npm(
    "install",
    "--prefix",
    dir,
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    join(dir, pack.filename),
  );
  const help = execFileSync(
    join(dir, "node_modules", ".bin", name),
    ["--help"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.match(help, /--trail-pct/);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {plan,watch,status,cancel,advance,preview,exchanges} from '${name}'
 import assert from 'node:assert/strict'
 assert.equal(exchanges.length,10)
 for(const method of [plan,watch,status,cancel,advance,preview])assert.equal(typeof method,'function')
 `,
    ],
    { cwd: dir },
  );
  console.log("Packed CLI and ESM exports passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
