import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  lstat,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { electronExecutable } from "../verify/electron-node-loader.mjs";
import { createTemplateLibrary } from "../../packages/dsh-desktop-office/lib/templates.js";
import {
  officeOutputIsCurrent,
  officeOutputReceipt,
  recordOfficeOutput,
  replaceDirectory,
} from "./prepare.mjs";

const exec = promisify(execFile);
const project = resolve(import.meta.dirname, "../..");
const sources = join(project, "packages/dsh-desktop-office/sources");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * One LibreOffice call. annual-business recalculates in a few seconds; macOS CI
 * sometimes blocks. Bounding this deadline allows prompt process recycling.
 */
export const officeCliTimeoutMs = 30_000;

/** Fresh process after a hang. The same workbook then finishes on the next attempt. */
export const officeCliAttempts = 3;

/** Electron startup happens before the Kit timer, so the process limit is longer than 30s. */
export function officeCliCommand(
  executable,
  script,
  args,
  timeoutMs = officeCliTimeoutMs,
) {
  return {
    file: executable,
    args: [script, ...args, "--timeout-ms", String(timeoutMs)],
    timeout: timeoutMs + 60_000,
  };
}

export function officeCliTimedOut(error) {
  const textOf = (value) => {
    if (Buffer.isBuffer(value)) return value.toString("utf8");
    return typeof value === "string" ? value : "";
  };
  const text =
    error && typeof error === "object"
      ? [
          textOf("stderr" in error ? error.stderr : ""),
          textOf("stdout" in error ? error.stdout : ""),
          textOf("message" in error ? error.message : ""),
        ].join("\n")
      : "";
  if (text.includes('"code":"timeout"')) return true;
  return Boolean(
    error &&
    typeof error === "object" &&
    error.killed === true &&
    error.signal === "SIGTERM",
  );
}

/** Retry only a Kit timeout or the outer process kill. Other failures stop immediately. */
export async function runOfficeCli(label, run, attempts = officeCliAttempts) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt === attempts || !officeCliTimedOut(error)) throw error;
      console.log(
        `Office ${label} timed out, retrying (${attempt + 1}/${attempts})`,
      );
    }
  }
}

async function files(root, prefix = "") {
  const result = [];
  for (const entry of (
    await readdir(join(root, prefix), { withFileTypes: true })
  ).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink())
      throw new Error("Office template inputs must be regular files");
    if (entry.isDirectory()) result.push(...(await files(root, name)));
    else if (entry.isFile()) result.push(name);
  }
  return result;
}

/** Generate all previews with the same installed Kit used by Office tasks. */
export async function prepareOfficeTemplates({
  runtime = join(project, ".build/office-runtime"),
  cache = join(project, ".build/office-template-cache"),
  incremental = false,
} = {}) {
  const manifest = JSON.parse(
    await readFile(join(runtime, "primary-runtime/runtime.json"), "utf8"),
  );
  const python = join(
    runtime,
    "primary-runtime/dependencies/python",
    ...(manifest.platform === "win32" ? ["python.exe"] : ["bin/python3"]),
  );
  const kit = JSON.parse(
    await readFile(
      join(project, "node_modules/@deepseek-ai/libreoffice-kit/package.json"),
      "utf8",
    ),
  );
  const inputs = await files(sources);
  const fingerprint = hash(
    Buffer.concat([
      Buffer.from(
        JSON.stringify({
          format: 2,
          platform: manifest.platform,
          arch: manifest.arch,
          payload: manifest.payloadDigest,
          kit: kit.version,
        }),
      ),
      await readFile(fileURLToPath(import.meta.url)),
      await readFile(join(project, "package-lock.json")),
      await readFile(join(project, "build/office-cli.mjs")),
      await readFile(join(project, "build/office-engine-resolution.mjs")),
      await readFile(join(import.meta.dirname, "normalize-package.py")),
      await readFile(join(import.meta.dirname, "check-templates.py")),
      ...(await Promise.all(
        inputs.map(async (path) =>
          Buffer.concat([
            Buffer.from(path),
            await readFile(join(sources, path)),
          ]),
        ),
      )),
    ]),
  );
  const saved = join(cache, fingerprint);
  const output = join(runtime, "templates");
  const receipt = officeOutputReceipt(cache, output);
  if (incremental && await officeOutputIsCurrent(runtime, receipt, fingerprint, ["templates"])) {
    console.log(`Office template resources are up to date: ${fingerprint.slice(0, 12)}`);
    return;
  }
  await rm(receipt, { force: true });
  await mkdir(cache, { recursive: true });
  let cached = false;
  try {
    cached = (await lstat(saved)).isDirectory();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!cached) {
    const staging = await mkdtemp(join(cache, ".templates-"));
    try {
      const legacy = JSON.parse(
        await readFile(join(sources, "catalog.json"), "utf8"),
      );
      for (const item of legacy)
        await cp(join(sources, item.source), join(staging, item.id), {
          recursive: true,
        });
      const ordered = [
        legacy.find((x) => x.id === "government-notice"),
        ...legacy.filter(
          (x) => x.mode === "word" && x.id !== "government-notice",
        ),
        ...legacy.filter((x) => x.mode === "excel"),
      ];
      const catalog = [];
      const cli = async (args) =>
        runOfficeCli(args[0] ?? "libreoffice", async () => {
          const outputFlag = args.indexOf("--output");
          const directoryFlag = args.indexOf("--output-dir");
          const produced =
            outputFlag >= 0
              ? args[outputFlag + 1]
              : directoryFlag >= 0
                ? args[directoryFlag + 1]
                : undefined;
          // A timed-out helper may leave the exclusive output behind; the next call opens it with wx.
          if (produced) await rm(produced, { recursive: true, force: true });
          const command = officeCliCommand(
            electronExecutable(project),
            join(project, "build/office-cli.mjs"),
            args,
          );
          const { stdout } = await exec(command.file, command.args, {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
            timeout: command.timeout,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          });
          return JSON.parse(stdout.trim());
        });
      for (const source of ordered) {
        const { source: sourcePath, previewPages, ...item } = source;
        const directory = join(staging, item.id);
        const sampleFile =
          item.sampleFile ??
          (item.mode === "word" ? "example.docx" : "example.xlsx");
        const sample = join(directory, sampleFile);
        if (item.id === "government-notice") {
          item.title = "公文写作 · 通知";
          item.titleEn = "Official notice";
        }
        if (item.mode === "excel") {
          const calculated = join(directory, "calculated.xlsx");
          await cli(["recalculate", "--input", sample, "--output", calculated]);
          await exec(
            python,
            [
              "-I",
              "-B",
              join(import.meta.dirname, "normalize-package.py"),
              calculated,
            ],
            { timeout: 30_000 },
          );
          await rename(calculated, sample);
        }
        const images = [],
          sheets = [],
          missingFonts = new Set();
        const render = async (extra = []) => {
          const result = await cli([
            "render",
            "--input",
            sample,
            "--output-dir",
            join(staging, `.render-${item.id}-${images.length}`),
            "--dpi",
            "100",
            ...extra,
          ]);
          for (const font of result.missingFonts ?? []) missingFonts.add(font);
          return result.images;
        };
        if (item.mode === "word") {
          // Export the printable page: Writer tiles include editing boundaries.
          const pdf = join(staging, `.print-${item.id}.pdf`);
          const exported = await cli([
            "convert",
            "--input",
            sample,
            "--output",
            pdf,
          ]);
          for (const font of exported.missingFonts ?? [])
            missingFonts.add(font);
          const printed = await cli([
            "render",
            "--input",
            pdf,
            "--output-dir",
            join(staging, `.render-${item.id}-print`),
            "--dpi",
            "100",
          ]);
          images.push(...printed.images);
        } else
          for (const page of previewPages) {
            console.log(
              `Office preview: ${item.id}, ${page.sheet} ${page.range}`,
            );
            let sheet = sheets.find((x) => x.name === page.sheet);
            if (!sheet) {
              sheet = { name: page.sheet, pages: [] };
              sheets.push(sheet);
            }
            for (const image of await render([
              "--sheet",
              page.sheet,
              "--range",
              page.range,
            ])) {
              images.push(image);
              sheet.pages.push(images.length);
            }
          }
        const pageDirectory = join(directory, "pages");
        await mkdir(pageDirectory);
        const normalize = `import sys,json\nfrom PIL import Image,ImageChops\nfrom pathlib import Path\nx=json.loads(sys.argv[1])\nfor i,p in enumerate(x['images'],1):\n im=Image.open(p['path']).convert('RGBA')\n bg=Image.new('RGBA',im.size,'white');bg.alpha_composite(im);bg=bg.convert('RGB')\n if ImageChops.difference(bg,Image.new('RGB',bg.size,bg.getpixel((0,0)))).getbbox() is None: raise RuntimeError('Office preview is blank')\n bg.save(Path(x['directory'])/'pages'/f'{i}.webp',format='WEBP',quality=86)\n if i==1:\n  bg.thumbnail((720,1020));bg.save(Path(x['directory'])/'thumbnail.webp',format='WEBP',quality=86)\n`;
        await exec(
          python,
          ["-I", "-B", "-c", normalize, JSON.stringify({ images, directory })],
          { timeout: 30_000 },
        );
        const revisions = Object.fromEntries(
          await Promise.all(
            (await files(directory)).map(async (file) => [
              file,
              hash(await readFile(join(directory, file))),
            ]),
          ),
        );
        catalog.push({
          ...item,
          sampleFile,
          pages: images.length,
          pageAspectRatios: images.map((x) => x.width / x.height),
          ...(sheets.length ? { sheets } : {}),
          missingFonts: [...missingFonts],
          revision: hash(Buffer.from(JSON.stringify(revisions))).slice(0, 24),
          files: revisions,
        });
        console.log(`Office example: ${item.id}, ${images.length} pages`);
      }
      for (const entry of await readdir(staging)) {
        if (entry.startsWith(".render-") || entry.startsWith(".print-"))
          await rm(join(staging, entry), { recursive: true, force: true });
      }
      await writeFile(
        join(staging, "catalog.json"),
        JSON.stringify(catalog, null, 2) + "\n",
      );
      await exec(
        python,
        [
          "-I",
          "-B",
          join(import.meta.dirname, "check-templates.py"),
          staging,
          sources,
        ],
        { timeout: 30_000 },
      );
      // Windows can refuse this rename while a scanner still has the new tree open.
      try {
        await replaceDirectory(staging, saved);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.startsWith("Office runtime is locked")
        )
          throw error;
        await cp(staging, saved, {
          recursive: true,
          dereference: true,
          force: true,
        });
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  const library = await createTemplateLibrary(saved);
  for (const item of await library.list())
    for (const file of Object.keys(library.entry(item.id).files))
      await library.asset(item.id, file);
  await exec(
    python,
    [
      "-I",
      "-B",
      join(import.meta.dirname, "check-templates.py"),
      saved,
      sources,
    ],
    { timeout: 30_000 },
  );
  // Copy aside, then swap the whole tree. A locked live directory stays until the incoming rename lands.
  const published = await mkdtemp(
    join(dirname(output), ".office-templates-"),
  );
  try {
    await cp(saved, published, { recursive: true });
    await replaceDirectory(published, output);
    if (incremental)
      await recordOfficeOutput(runtime, receipt, fingerprint, ["templates"]);
  } finally {
    await rm(published, { recursive: true, force: true });
  }
  console.log(
    `Office template resources prepared: ${fingerprint.slice(0, 12)}`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await prepareOfficeTemplates({ incremental: process.argv.includes("--incremental") });
