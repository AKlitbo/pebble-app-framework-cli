/**
 * Specs for paf spec, which builds and runs a unit's C host specs.
 *
 * The walk decides which specs run and with what on the include path. One it misses never runs and
 * reads as passing, and one built without its face's folder fails on a header only the face has. The
 * exit code is what CI reads, so one failing spec has to fail the command without stopping the rest.
 */
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { COMMIT, currentUnit, fakeRunner, makeContext, makeTree } from '../testing/tree.ts';
import { findSpecs, spec } from './spec.ts';

/** A face unit's appinfo. */
const APPINFO = JSON.stringify({ name: 'runtime' });

/** What a unit's paf/ holds for the specs, so its core and Unity build. */
const C_SPEC_FILES = {
  'watchfaces/runtime/paf/tools/c-spec/unity/unity.c': '',
  'watchfaces/runtime/paf/c/core/layout/layout_string.c': '',
};

/** The unit's current files plus a face, its specs, and the framework's C spec tools. */
function runtimeUnit(files: Record<string, string>): Record<string, string> {
  return { ...currentUnit('runtime'), 'watchfaces/runtime/pebble.appinfo.json': APPINFO, ...C_SPEC_FILES, ...files };
}

/** A fake runner whose readying step finds the pinned commit, with the rest answered by `answer`. */
function specRunner(answer: (command: string, args: string[]) => { code: number } | undefined = () => undefined) {
  return fakeRunner((command, args) => (args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : answer(command, args)));
}

describe('findSpecs', () => {
  /** A spec builds with the .c beside it when there is one, and a header-only unit's spec builds alone. */
  test('takes the sibling source only when there is one', () => {
    const root = makeTree({
      'pebble.appinfo.json': APPINFO,
      'src/c/look/look_code.spec.c': '',
      'src/c/look/look_code.c': '',
      'src/c/ops/plugin_ids.spec.c': '',
    });

    const result = findSpecs(root);

    expect(result).toEqual({
      runs: [
        { spec: 'src/c/look/look_code.spec.c', sources: ['src/c/look/look_code.spec.c', 'src/c/look/look_code.c'], includes: ['src/c'], face: null, program: 'targets/spec/src/c/look/look_code.spec' },
        { spec: 'src/c/ops/plugin_ids.spec.c', sources: ['src/c/ops/plugin_ids.spec.c'], includes: ['src/c'], face: null, program: 'targets/spec/src/c/ops/plugin_ids.spec' },
      ],
      stray: [],
      lib: null,
    });
  });

  /** The framework's own specs in paf/ and anything under targets/ or node_modules/ are not the unit's to run. */
  test('leaves out the framework copy, the sandboxes, and the installs', () => {
    const root = makeTree({
      'pebble.appinfo.json': APPINFO,
      'paf/c/core/layout/layout_string.spec.c': '',
      'targets/emery/src/c/look/look_code.spec.c': '',
      'node_modules/thing/src/c/thing.spec.c': '',
    });

    const result = findSpecs(root);

    expect(result).toEqual({ runs: [], stray: [], lib: null });
  });

  /**
   * A lib spec can read a header only a face has, such as its ring size, so it runs once for each face
   * with that face's folder first. Every lib spec also needs the link named for the lib, or an include of
   * `<lib>/...` fails. The faces sit outside the lib, so a program named by the spec's own path through
   * ../.. would be written outside the lib's targets/spec, beside the face's sources.
   */
  test("runs a lib spec once for each face, and a face's spec with its own folder, all inside targets/spec", () => {
    const root = makeTree({
      'libs/panel-kit/paf.lib.json': JSON.stringify({ faces: ['../../watchfaces/gridlock', '../../watchfaces/sidereel'] }),
      'libs/panel-kit/src/c/engine/round_rows.spec.c': '',
      'libs/panel-kit/src/c/engine/round_rows.c': '',
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
      'watchfaces/gridlock/src/c/main.c': '',
      'watchfaces/gridlock/src/c/dial.spec.c': '',
      'watchfaces/sidereel/pebble.appinfo.json': '{}',
      'watchfaces/sidereel/src/c/main.c': '',
    });
    const shared = ['src/c/engine/round_rows.spec.c', 'src/c/engine/round_rows.c'];

    const result = findSpecs(path.join(root, 'libs', 'panel-kit'));

    expect(result).toEqual({
      runs: [
        { spec: '../../watchfaces/gridlock/src/c/dial.spec.c', sources: ['../../watchfaces/gridlock/src/c/dial.spec.c'], includes: ['../../watchfaces/gridlock/src/c', 'src/c', 'targets/spec/.inc'], face: null, program: 'targets/spec/gridlock/src/c/dial.spec' },
        { spec: 'src/c/engine/round_rows.spec.c', sources: shared, includes: ['../../watchfaces/gridlock/src/c', 'src/c', 'targets/spec/.inc'], face: 'gridlock', program: 'targets/spec/gridlock/lib/src/c/engine/round_rows.spec' },
        { spec: 'src/c/engine/round_rows.spec.c', sources: shared, includes: ['../../watchfaces/sidereel/src/c', 'src/c', 'targets/spec/.inc'], face: 'sidereel', program: 'targets/spec/sidereel/lib/src/c/engine/round_rows.spec' },
      ],
      stray: [],
      lib: 'panel-kit',
    });
  });

  /** A face's spec outside its src/c would never run, and pass by never running. */
  test("names a spec in a lib's face that sits outside its src/c", () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': JSON.stringify({ faces: ['../../watchfaces/gridlock'] }),
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
      'watchfaces/gridlock/tools/mask.spec.c': '',
    });

    const result = findSpecs(path.join(root, 'libs', 'kit'));

    expect(result.stray).toEqual(['../../watchfaces/gridlock/tools/mask.spec.c']);
  });

  /** A family's specs read as stray would tell the reader to move them, when the whole unit has to move to a lib. */
  test('refuses a family left from paf 2 rather than calling its specs stray', () => {
    const root = makeTree({
      'core/c/engine/round_rows.spec.c': '',
      'gridlock/pebble.appinfo.json': '{}',
    });

    const result = () => findSpecs(root);

    expect(result).toThrow(/is a family, with gridlock beside its core\/, and paf 3\.0\.0 reads libs instead/);
  });

  /** The lib's name is the link the specs include its headers through, so a quote in it would make a link the framework's build refuses. */
  test("refuses a lib whose folder name the framework's build cannot stage", () => {
    const root = makeTree({
      "libs/it's/paf.lib.json": JSON.stringify({ faces: [] }),
      "libs/it's/src/c/a.spec.c": '',
    });

    const result = () => findSpecs(path.join(root, 'libs', "it's"));

    expect(result).toThrow('the lib name "it\'s" cannot start with a dot or hold a quote, a slash, or a backslash. Rename the lib\'s folder');
  });

  /** A spec outside the folders paf builds from would never run, and pass by never running. */
  test('names a spec in a face that sits outside its src/c', () => {
    const root = makeTree({
      'pebble.appinfo.json': APPINFO,
      'tools/masks/mask.spec.c': '',
    });

    const result = findSpecs(root);

    expect(result.stray).toEqual(['tools/masks/mask.spec.c']);
  });
});

describe('spec', () => {
  /** One failing spec stopped the run, so the specs after it were never run and their failures never seen. */
  test('runs every spec to the end and fails when one fails', () => {
    const root = makeTree(runtimeUnit({
      'watchfaces/runtime/src/c/a.spec.c': '',
      'watchfaces/runtime/src/c/b.spec.c': '',
    }));
    const unit = path.join(root, 'watchfaces', 'runtime');
    const first = path.join(unit, 'targets', 'spec', 'src', 'c', 'a.spec');
    const { run, calls } = specRunner((command) => (command === first ? { code: 1 } : undefined));
    const { ctx, printed } = makeContext(root, run);

    const result = spec(ctx, undefined);

    expect(result).toBe(1);
    expect(calls.filter((call) => call.command.startsWith(unit)).map((call) => call.command)).toEqual([first, path.join(unit, 'targets', 'spec', 'src', 'c', 'b.spec')]);
    expect(printed).toContain('spec failed in watchfaces/runtime src/c/a.spec.c');
  });

  /** A program that did not build has nothing to run, and an old one left in targets/ would pass in its place. */
  test('does not run a spec that did not build', () => {
    const root = makeTree(runtimeUnit({ 'watchfaces/runtime/src/c/a.spec.c': '' }));
    const unit = path.join(root, 'watchfaces', 'runtime');
    const { run, calls } = specRunner((command, args) => (command === 'cc' && args.includes('src/c/a.spec.c') ? { code: 1 } : undefined));
    const { ctx, printed } = makeContext(root, run);

    const result = spec(ctx, undefined);

    expect(result).toBe(1);
    expect(calls.filter((call) => call.command.startsWith(unit))).toEqual([]);
    expect(printed).toContain('spec failed in watchfaces/runtime src/c/a.spec.c');
  });

  /**
   * The watch build puts the framework's C and each plugin's c/ ahead of the face's folders. A spec in
   * another order could read a different header than the watch, or miss a plugin header the face includes.
   */
  test("builds a spec with the watch build's include order", () => {
    const root = makeTree(runtimeUnit({
      'watchfaces/runtime/paf/plugins/dev/c/dev/dev_walk.h': '',
      'watchfaces/runtime/src/c/a.spec.c': '',
    }));
    const { run, calls } = specRunner();
    const { ctx } = makeContext(root, run);

    spec(ctx, undefined);

    const build = calls.find((call) => call.command === 'cc' && call.args.includes('src/c/a.spec.c'));
    const result = build?.args.filter((arg) => arg.startsWith('-I'));

    expect(result).toEqual(['-Ipaf/c/core', '-Ipaf/c/pebble', '-Ipaf/plugins/dev/c', '-Isrc/c', '-Ipaf/tools/c-spec/host', '-Ipaf/tools/c-spec/unity']);
  });

  /** A spec whose program path was already taken threw out of the run, so the specs and units after it never ran. */
  test('runs the next spec when building one throws', () => {
    const root = makeTree(runtimeUnit({
      'watchfaces/runtime/src/c/a.spec.c': '',
      'watchfaces/runtime/src/c/b.spec.c': '',
      // a file where a's program needs a folder
      'watchfaces/runtime/targets/spec/src/c': '',
    }));
    const { run } = specRunner();
    const { ctx, printed } = makeContext(root, run);

    const result = spec(ctx, undefined);

    expect(result).toBe(1);
    expect(printed).toContain('spec failed in watchfaces/runtime src/c/a.spec.c, watchfaces/runtime src/c/b.spec.c');
  });

  /** A framework from before the C spec tools has no Unity to build with, which cc would only report as a missing file. */
  test('says so when the framework has no tools/c-spec', () => {
    const root = makeTree({ ...currentUnit('runtime'), 'watchfaces/runtime/pebble.appinfo.json': APPINFO, 'watchfaces/runtime/src/c/a.spec.c': '' });
    const { run, calls } = specRunner();
    const { ctx, printed } = makeContext(root, run);

    const result = spec(ctx, undefined);

    expect(result).toBe(1);
    expect(calls.filter((call) => call.command === 'cc')).toEqual([]);
    expect(printed.some((line) => line.includes('paf/ has no tools/c-spec'))).toBe(true);
  });

  /** A unit with no C specs is not a failure, and it needs no sync to say so. */
  test('passes a unit with no specs without readying it', () => {
    const root = makeTree({ ...currentUnit('runtime'), 'watchfaces/runtime/pebble.appinfo.json': APPINFO });
    const { run, calls } = specRunner();
    const { ctx, printed } = makeContext(root, run);

    const result = spec(ctx, undefined);

    expect(result).toBe(0);
    expect(calls).toEqual([]);
    expect(printed).toContain('watchfaces/runtime has no C specs');
  });
});
