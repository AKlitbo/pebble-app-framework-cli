/**
 * paf spec: builds a unit's C host specs with the Unity and host stubs its framework ships, and runs them.
 *
 * Each `*.spec.c` is its own program, built from the spec, the `.c` beside it, the whole of the
 * framework's core, and Unity, the way the framework's `tools/c-spec/README.md` gives it. The programs and
 * the objects land in the unit's gitignored `targets/spec/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { APPINFO_REL, findUnit, unitFaces, type Unit } from '../repo/units.ts';
import type { Context } from '../shared/context.ts';
import { messageOf } from '../shared/errors.ts';
import { inSentence } from '../shared/words.ts';
import { notTheUnits, tryReady } from './run.ts';
import { unitsOf } from './sync.ts';

/** Where the programs go, from the unit. */
export const SPEC_DIR = 'targets/spec';

/** Unity and the host stubs, from the unit. A framework older than the C spec tools has no such folder. */
export const C_SPEC_DIR = 'paf/tools/c-spec';

/** The framework's core, every source of which goes into every spec. */
const CORE_DIR = 'paf/c/core';

/** The framework's own spec flags. CI fails on any warning, so -Werror is on. */
const FLAGS = ['-std=c11', '-Wall', '-Wextra', '-Wno-unused-parameter', '-Wno-stringop-truncation', '-fwrapv', '-O2', '-Werror', '-DUNITY_USE_FLUSH_STDOUT'];

/** The framework's C, first on the include path as in the watch build. */
const FRAMEWORK_C = [CORE_DIR, 'paf/c/pebble'];

/** The host stubs and Unity, last on the include path, after everything the watch build also has. */
const SPEC_TOOLS = [`${C_SPEC_DIR}/host`, `${C_SPEC_DIR}/unity`];

/** The folder under targets/spec/ holding the link a family's headers are included through. */
const LINK_DIR = `${SPEC_DIR}/.inc`;

/** The folder under targets/spec/ holding core's and Unity's objects. */
const OBJECT_DIR = `${SPEC_DIR}/.paf`;

/** One spec program, with every path from the unit and forward slashes. */
export type SpecRun = {
  spec: string;
  sources: string[];
  includes: string[];
  face: string | null;
  program: string;
};

/** A unit's spec programs, the specs that sit where paf cannot tell how to build them, and a family's name. */
export type FoundSpecs = {
  runs: SpecRun[];
  stray: string[];
  family: string | null;
};

/** Every file under a folder whose name passes a test, from the unit, with forward slashes, in path order. */
function filesUnder(unitDir: string, from: string, wanted: (name: string) => boolean): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !notTheUnits(entry.name)) {
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && wanted(entry.name)) {
        found.push(path.relative(unitDir, path.join(dir, entry.name)).split(path.sep).join('/'));
      }
    }
  };

  walk(path.join(unitDir, from));

  return found.sort();
}

/**
 * The name a family's headers are included under, the same one the framework's build stages its core as.
 * It is the unit's folder name unless the unit's package.json sets `"framework": { "family": "<name>" }`.
 */
function familyName(unitDir: string): string {
  let set: unknown;

  try {
    set = JSON.parse(fs.readFileSync(path.join(unitDir, 'package.json'), 'utf8'))?.framework?.family;
  } catch {
    set = undefined;
  }

  const name = typeof set === 'string' && set ? set : path.basename(path.resolve(unitDir));

  // the name becomes a link under targets/spec/, so a slash or a leading dot would put it somewhere else
  if (name.startsWith('.') || /[\\/]/.test(name)) {
    throw new Error(`the family name "${name}" cannot start with a dot or hold a slash. Set "framework": { "family": "<name>" } in package.json`);
  }

  return name;
}

/**
 * The program a spec builds into, with the face it runs for in front when there is one. It keeps the
 * .spec, so weather.spec.c and a weather/ folder of specs beside it never ask for one path as a file and
 * a folder.
 */
function programOf(file: string, face: string | null): string {
  return path.posix.join(SPEC_DIR, face ?? '', file.replace(/\.c$/, ''));
}

/**
 * Each listed plugin's c/ in paf/, by path from the unit. The watch build puts them on the include path
 * after the framework's own C, so a face includes a plugin header such as `dev/dev_walk.h` by its folder.
 */
function pluginC(unitDir: string): string[] {
  const plugins = path.join(unitDir, 'paf', 'plugins');

  if (!fs.existsSync(plugins)) {
    return [];
  }

  return fs.readdirSync(plugins, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(plugins, entry.name, 'c')))
    .map((entry) => `paf/plugins/${entry.name}/c`)
    .sort();
}

/**
 * Finds a unit's specs and works out each program they make.
 *
 * In a unit that is a face, a spec sits under src/c and builds with src/c on the path. In a family a face's
 * spec sits under its own src/c and builds with that, the family's core/c, and a link named for the family
 * to core/c, since the family's headers are included as `<family>/...`. A spec under core/c runs once for
 * each face with a src/c, with that face's src/c on the path, since it may read a header only the face has,
 * such as a ring size. A spec anywhere else is stray, since nothing says what it builds with.
 *
 * @param unitDir The unit's folder.
 * @return The programs, the stray specs, and the family's name, or null for a unit that is a face.
 */
export function findSpecs(unitDir: string): FoundSpecs {
  const specs = filesUnder(unitDir, '.', (name) => name.endsWith('.spec.c'));
  const sourcesOf = (file: string): string[] => {
    const sibling = file.replace(/\.spec\.c$/, '.c');

    return fs.existsSync(path.join(unitDir, sibling)) ? [file, sibling] : [file];
  };
  const runs: SpecRun[] = [];
  const stray: string[] = [];

  if (fs.existsSync(path.join(unitDir, APPINFO_REL))) {
    for (const file of specs) {
      if (file.startsWith('src/c/')) {
        runs.push({ spec: file, sources: sourcesOf(file), includes: ['src/c'], face: null, program: programOf(file, null) });
      } else {
        stray.push(file);
      }
    }

    return { runs, stray, family: null };
  }

  const faces = unitFaces(unitDir).map((face) => face.rel).filter((rel) => fs.existsSync(path.join(unitDir, rel, 'src', 'c')));
  const family = specs.length ? familyName(unitDir) : null;
  const familyIncludes = ['core/c', LINK_DIR];

  for (const file of specs) {
    const face = faces.find((rel) => file.startsWith(`${rel}/src/c/`));

    if (file.startsWith('core/c/')) {
      // with no face to read a header from, the spec still runs once on the family's own folders
      for (const each of faces.length ? faces : [null]) {
        const includes = each ? [`${each}/src/c`, ...familyIncludes] : familyIncludes;

        runs.push({ spec: file, sources: sourcesOf(file), includes, face: each, program: programOf(file, each) });
      }
    } else if (face) {
      runs.push({ spec: file, sources: sourcesOf(file), includes: [`${face}/src/c`, ...familyIncludes], face: null, program: programOf(file, null) });
    } else {
      stray.push(file);
    }
  }

  return { runs, stray, family };
}

/** Runs the C compiler in a unit and says whether it passed, naming cc once when it is not there at all. */
function compile(ctx: Context, unit: Unit, args: string[], out: string): boolean {
  fs.mkdirSync(path.join(unit.dir, path.dirname(out)), { recursive: true });

  const result = ctx.run('cc', [...FLAGS, ...args, '-o', out], { cwd: unit.dir });

  if (result.code === 127) {
    throw new Error(`no C compiler called cc here. Install gcc${result.stderr ? ` (${result.stderr.trim()})` : ''}`);
  }

  return result.code === 0;
}

/**
 * Builds Unity and each source in the framework's core into objects once for the unit, so each spec only
 * links them. Core and Unity only read the framework's folders, so the unit's own include path changes
 * nothing in them. They are linked as objects rather than from a library, so a face source that defines a
 * name core also defines fails to link, the same as a build of everything at once.
 *
 * @return The objects, or null when one did not build.
 */
function buildObjects(ctx: Context, unit: Unit): string[] | null {
  const includes = [...FRAMEWORK_C, ...SPEC_TOOLS].map((dir) => `-I${dir}`);
  const sources = [`${C_SPEC_DIR}/unity/unity.c`, ...filesUnder(unit.dir, CORE_DIR, (name) => name.endsWith('.c') && !name.endsWith('.spec.c'))];
  const objects: string[] = [];

  for (const source of sources) {
    const object = path.posix.join(OBJECT_DIR, source.replace(/^paf\//, '').replace(/\.c$/, '.o'));

    if (!compile(ctx, unit, [...includes, '-c', source], object)) {
      return null;
    }

    objects.push(object);
  }

  return objects;
}

/** Points targets/spec/.inc/<family> at the family's core/c, so `<family>/...` includes find it. */
function linkFamily(unit: Unit, family: string): void {
  const link = path.join(unit.dir, ...LINK_DIR.split('/'), family);

  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.rmSync(link, { force: true });

  // the type only counts on Windows, where a junction needs no admin rights
  fs.symlinkSync(path.join(unit.dir, 'core', 'c'), link, 'junction');
}

/**
 * Builds and runs every spec in one unit, each to the end whether or not another failed.
 *
 * @return The runs that failed, named for the summary, or the unit alone when it could not get as far.
 */
function specUnit(ctx: Context, unit: Unit): string[] {
  let found: FoundSpecs;

  try {
    found = findSpecs(unit.dir);
  } catch (error) {
    ctx.print(`${unit.where}: ${messageOf(error)}`);
    return [unit.where];
  }

  if (found.stray.length) {
    ctx.print(`${unit.where}: ${inSentence(found.stray)} ${found.stray.length === 1 ? 'sits' : 'sit'} outside a face's src/c and a family's core/c, so paf cannot tell what ${found.stray.length === 1 ? 'it builds' : 'they build'} with. Move each beside the C it covers`);
    return [unit.where];
  }

  // a unit with no specs needs no paf/, so it passes without a sync
  if (found.runs.length === 0) {
    ctx.print(`${unit.where} has no C specs`);
    return [];
  }

  if (!tryReady(ctx, unit)) {
    return [unit.where];
  }

  if (!fs.existsSync(path.join(unit.dir, C_SPEC_DIR, 'unity', 'unity.c'))) {
    ctx.print(`${unit.where}: paf/ has no tools/c-spec, so its framework is older than the C spec tools. Pin a framework that ships them to run its specs`);
    return [unit.where];
  }

  let objects: string[] | null;

  try {
    objects = buildObjects(ctx, unit);

    if (found.family) {
      linkFamily(unit, found.family);
    }
  } catch (error) {
    ctx.print(`${unit.where}: ${messageOf(error)}`);
    return [unit.where];
  }

  if (!objects) {
    ctx.print(`${unit.where}: the framework's core or Unity did not build, so no spec ran`);
    return [unit.where];
  }

  const failed: string[] = [];
  const plugins = pluginC(unit.dir);

  for (const run of found.runs) {
    const label = `${unit.where} ${run.spec}${run.face ? ` for ${run.face}` : ''}`;

    ctx.print(`== spec: ${label} ==`);

    // the framework's C and the plugins come before the unit's folders, in the watch build's order, so a
    // spec finds the same header the watch does
    const includes = [...FRAMEWORK_C, ...plugins, ...run.includes, ...SPEC_TOOLS].map((dir) => `-I${dir}`);

    // a spec that cannot be built or started fails on its own, and the rest still run
    try {
      const built = compile(ctx, unit, [...includes, ...run.sources, ...objects], run.program);

      if (!built || ctx.run(path.join(unit.dir, ...run.program.split('/')), [], { cwd: unit.dir }).code !== 0) {
        failed.push(label);
      }
    } catch (error) {
      ctx.print(`${label}: ${messageOf(error)}`);
      failed.push(label);
    }
  }

  return failed;
}

/**
 * paf spec [unit]
 *
 * Every unit runs to the end whether or not another failed, so one failure never hides the rest.
 *
 * @param ctx The command context.
 * @param target A unit or face, or undefined for every unit.
 * @return The exit code.
 */
export function spec(ctx: Context, target: string | undefined): number {
  if (ctx.platform === 'win32') {
    throw new Error('paf spec runs where a C compiler builds Linux programs, which on Windows means WSL');
  }

  const units = unitsOf(ctx);
  const failed: string[] = [];

  for (const unit of target ? [findUnit(units, target)] : units) {
    ctx.print(`== spec: ${unit.where} ==`);
    failed.push(...specUnit(ctx, unit));
  }

  if (failed.length) {
    ctx.print(`spec failed in ${failed.join(', ')}`);
    return 1;
  }

  return 0;
}
