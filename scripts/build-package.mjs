import { execFileSync } from "node:child_process";
import { copyFile, readFile, readdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
await rm("dist", { recursive: true, force: true });
execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { stdio: "inherit" });

const license = new URL("../LICENSE", import.meta.url);
const banner = { js: "/*! lloom\n" + (await readFile(license, "utf8")).trimEnd() + "\n*/" };
const settings = {
  bundle: true,
  loader: { ".md": "text" },
  packages: "external",
  platform: "neutral",
  target: "es2022",
  banner,
};

const declarations = (await readdir("src")).filter(file => /\.d\.(ts|cts)$/.test(file));
const entries = process.argv.slice(2).filter(arg => arg.startsWith("--entry="))
  .map(arg => arg.slice("--entry=".length));
if (!entries.length) entries.push("index");
await Promise.all([
  ...entries.flatMap(entry => [
    build({ ...settings, entryPoints: [`src/${entry}.ts`], format: "cjs", outfile: `dist/${entry}.cjs` }),
    build({ ...settings, entryPoints: [`src/${entry}.ts`], format: "esm", outfile: `dist/${entry}.js` }),
  ]),
  ...process.argv.slice(2).filter(arg => arg.startsWith("--css=")).map(arg => {
    const name = arg.slice("--css=".length);
    return build({ entryPoints: [`src/${name}.css`], bundle: true, outfile: `dist/${name}.css` });
  }),
  ...declarations.map(file => copyFile("src/" + file, "dist/" + file)),
  ...(!process.argv.includes("--root-package") ? [copyFile(license, "LICENSE")] : []),
  ...(process.argv.includes("--css")
    ? [build({ entryPoints: ["src/styles.css"], bundle: true, outfile: "dist/ui.css" })]
    : []),
]);
