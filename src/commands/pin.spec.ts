/**
 * Specs for what paf pin refuses before it moves a unit.
 *
 * A pin is what a finished face is held to, so the cases worth pinning are a ref that would never move
 * again, and a refusal that has to leave paf.config.json and paf/ agreeing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { COMMIT, currentUnit, fakeRunner, makeContext, makeTree } from '../testing/tree.ts';
import { pin } from './pin.ts';

const PIN = JSON.stringify({ framework: 'v4.1.0', commit: COMMIT });

/** A repo with one unit pinned to v4.1.0, and the files given on top. */
function repoWith(files: Record<string, string> = {}): string {
  return makeTree({
    'watchfaces/mosaic/paf.config.json': PIN,
    'watchfaces/mosaic/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
    'watchfaces/mosaic/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }',
    ...files,
  });
}

/**
 * A runner whose sync after a pin completes: a tag offering the icons and thumbnails plugins, a fill that
 * writes nothing, and npm making node_modules.
 */
function syncingRun(root: string) {
  return fakeRunner((command, args) => {
    if (command === 'npm') {
      fs.mkdirSync(path.join(root, 'watchfaces', 'mosaic', 'node_modules'), { recursive: true });
    }

    if (args.includes('ls-tree')) {
      return { stdout: 'src/plugins/icons\0src/plugins/thumbnails\0' };
    }

    return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
  }).run;
}

/** A runner whose mirror has v4.2.0 at a commit, and a branch called main. */
const tagged = fakeRunner((command, args) => (args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined));

describe('pin', () => {
  /** The mirror only fetches tags, so a unit pinned to a branch stayed on the day it was pinned with nothing saying so. */
  test('refuses a ref that is not a version tag', () => {
    const root = repoWith();
    const { ctx } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'mosaic', 'main');

    expect(result).toThrow(/cannot pin main, which is not a framework version tag/);
  });

  /** The pin was written before the other system's install stopped the sync, so paf.config.json named a framework paf/ did not hold. */
  test('leaves paf.config.json alone when the install came from the other system', () => {
    const root = repoWith({ 'watchfaces/mosaic/node_modules/.paf-install.json': JSON.stringify({ platform: 'win32', lock: 'x' }) });
    const { ctx } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'mosaic', 'v4.2.0');

    expect(result).toThrow(/installed from win32/);
    expect(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).toBe(PIN);
  });

  /** A repo still on the submodule had its pin moved and then the sync refused to touch paf/, so the two disagreed. */
  test('leaves paf.config.json alone when paf/ is a framework paf did not fill', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf/.git': 'gitdir: ../.git/modules/paf\n' });
    const { ctx } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'mosaic', 'v4.2.0');

    expect(result).toThrow(/paf did not put there/);
    expect(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).toBe(PIN);
  });

  /**
   * pin refused a unit on a local framework and use pinned refused a moved tag, each pointing at the
   * other, so a local unit whose tag moved could not get back to any tag. A pin now moves it.
   */
  test('moves a unit on a local framework onto the tag', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf/.paf.json': JSON.stringify({ commit: COMMIT, local: '/work/pebble-app-framework' }) });
    const { run } = fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'watchfaces', 'mosaic', 'node_modules'), { recursive: true });
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(printed).toContain('mosaic moved off the local framework at /work/pebble-app-framework onto v4.2.0');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v4.2.0');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf', '.paf.json'), 'utf8'))).toEqual({ commit: COMMIT, tag: 'v4.2.0', plugins: [] });
  });

  /**
   * latest prefers a release, and a unit on a newer candidate was moved back to the older release, onto
   * a framework it had already moved past.
   */
  test('leaves a unit that is newer than the latest release where it is', () => {
    const candidate = JSON.stringify({ framework: 'v4.1.0-rc.27', commit: COMMIT });
    const root = repoWith(currentUnit('mosaic', 'v4.1.0-rc.27'));
    const { run } = fakeRunner((command, args) => {
      if (args.includes('tag')) {
        return { stdout: 'v4.0.0\nv4.1.0-rc.27\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    pin(ctx, 'mosaic', 'latest');

    expect(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).toBe(candidate);
    expect(printed).toContain('mosaic is on v4.1.0-rc.27, which is newer than latest, v4.0.0, so it stays');
  });

  /** A unit that listed a plugin its newer tag lacks was told it stays, and then the sync failed on the plugin. */
  test('refuses to stay on a tag without a plugin the unit lists, before saying it stays', () => {
    const root = repoWith({
      ...currentUnit('mosaic', 'v4.1.0-rc.27'),
      'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v4.1.0-rc.27', commit: COMMIT, plugins: { frame: {} } }),
    });
    const { run } = fakeRunner((command, args) => {
      if (args.includes('tag')) {
        return { stdout: 'v4.0.0\nv4.1.0-rc.27\n' };
      }

      if (args.includes('ls-tree')) {
        return { stdout: 'src/plugins/icons\0' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    const result = () => pin(ctx, 'mosaic', 'latest');

    expect(result).toThrow(/the unit lists the plugin frame, which v4\.1\.0-rc\.27 does not have/);
    expect(printed.filter((line) => line.includes('stays'))).toEqual([]);
  });

  /**
   * A unit on its clone was told it was on its pinned candidate, and paf pin latest left it on the clone
   * though every other pin moves a unit onto its tag.
   */
  test('moves a local unit newer than latest onto the tag it pins', () => {
    const root = repoWith({
      'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v4.1.0-rc.27', commit: COMMIT }),
      'watchfaces/mosaic/paf/.paf.json': JSON.stringify({ commit: COMMIT, local: '/work/pebble-app-framework' }),
    });
    const { run } = fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'watchfaces', 'mosaic', 'node_modules'), { recursive: true });
      }

      if (args.includes('tag')) {
        return { stdout: 'v4.0.0\nv4.1.0-rc.27\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    pin(ctx, 'mosaic', 'latest');

    expect(printed).toContain('mosaic pins v4.1.0-rc.27, which is newer than latest, v4.0.0, so it stays on v4.1.0-rc.27');
    expect(printed).toContain('mosaic moved off the local framework at /work/pebble-app-framework onto v4.1.0-rc.27');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf', '.paf.json'), 'utf8')).tag).toBe('v4.1.0-rc.27');
  });

  /** A pin to the tag a local unit already names moved it off its clone, and the only line said it was already on the tag. */
  test('says a local unit pinned again to its own tag moves off the clone', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf/.paf.json': JSON.stringify({ commit: COMMIT, local: '/work/pebble-app-framework' }) });
    const { ctx, printed } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.1.0');

    expect(printed).toContain('mosaic is already pinned to v4.1.0');
    expect(printed).toContain('mosaic moved off the local framework at /work/pebble-app-framework onto v4.1.0');
  });

  /** paf.config.json made for a new unit names no framework yet, and the one command meant to choose it refused. */
  test('gives a unit its first pin', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': '{}' });
    const { ctx, printed } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v4.2.0');
    expect(printed).toContain('mosaic: first pin, v4.2.0');
  });

  /** A half-edited appinfo stopped the pin after its changelog had printed, though the face names are only for a hint. */
  test('moves the pin when a face in the unit cannot be read', () => {
    // a unit that is one face reads its appinfo for the name, where a family takes names from its folders
    const root = repoWith({ 'watchfaces/mosaic/pebble.appinfo.json': '{ half edited' });
    const { ctx } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v4.2.0');
  });

  /** Moving back pointed at paf/CHANGELOG.md for the entries being left, and after the move that file no longer has them. */
  test('says where the entries being left behind are when moving back', () => {
    const root = repoWith();
    const { ctx, printed } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.0.0');

    expect(printed.find((line) => line.includes('changelog entries'))).toMatch(/being left behind\. The full list is in paf\/CHANGELOG\.md until the pin moves/);
  });

  /** A plugin app pinned to framework 5 builds as a watchface and stops partway, so the pin is where to catch it. */
  test('refuses a framework 5 tag for a plugin app before printing or writing anything', () => {
    const root = makeTree({
      'plugins/calendar-ical/paf.config.json': PIN,
      'plugins/calendar-ical/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
      'plugins/calendar-ical/pebble.appinfo.json': '{ "name": "calendar-ical", "projectType": "plugin" }',
    });
    const { run } = fakeRunner((command, args) => {
      if (args.includes('tag')) {
        return { stdout: 'v5.0.0\nv6.0.0-rc.1\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    const result = () => pin(ctx, 'calendar-ical', 'v5.0.0');

    expect(result).toThrow(/^cannot pin v5\.0\.0, since calendar-ical is a plugin app, and plugin apps need framework 6 or later\. Recent ones: v6\.0\.0-rc\.1$/);
    expect(printed).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'plugins', 'calendar-ical', 'paf.config.json'), 'utf8')).toBe(PIN);
  });

  /** A plugin app told a framework 3 tag needs paf 1.0.0 went looking for an old paf that cannot build it either. */
  test('tells a plugin app a framework 3 tag is too old for it, not for this paf', () => {
    const root = makeTree({
      'plugins/calendar-ical/paf.config.json': PIN,
      'plugins/calendar-ical/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
      'plugins/calendar-ical/pebble.appinfo.json': '{ "name": "calendar-ical", "projectType": "plugin" }',
    });
    const { ctx } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'calendar-ical', 'v3.0.0');

    expect(result).toThrow(/^cannot pin v3\.0\.0, since calendar-ical is a plugin app, and plugin apps need framework 6 or later/);
  });

  /**
   * Framework 6 is tried on candidates before it has a release, and latest read the framework 5 release,
   * so a plugin app was refused its own latest and had to name the candidate by hand.
   */
  test('takes the newest framework 6 candidate as latest for a plugin app', () => {
    const root = makeTree({
      'plugins/calendar-ical/paf.config.json': JSON.stringify({ framework: 'v6.0.0-rc.1', commit: COMMIT }),
      'plugins/calendar-ical/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
      'plugins/calendar-ical/pebble.appinfo.json': '{ "name": "calendar-ical", "projectType": "plugin" }',
    });
    const { run } = fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'plugins', 'calendar-ical', 'node_modules'), { recursive: true });
      }

      if (args.includes('tag')) {
        return { stdout: 'v5.0.0\nv6.0.0-rc.1\nv6.0.0-rc.2\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx } = makeContext(root, run);

    pin(ctx, 'calendar-ical', 'latest');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'calendar-ical', 'paf.config.json'), 'utf8')).framework).toBe('v6.0.0-rc.2');
  });

  /** A plugin app has no generators, so a hint to run them sends its developer looking for something that is not there. */
  test('leaves out the generator hint for a unit of plugin apps', () => {
    const root = makeTree({
      'plugins/calendar-ical/paf.config.json': JSON.stringify({ framework: 'v6.0.0-rc.1', commit: COMMIT }),
      'plugins/calendar-ical/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
      'plugins/calendar-ical/pebble.appinfo.json': '{ "name": "calendar-ical", "projectType": "plugin" }',
    });
    const { run } = fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'plugins', 'calendar-ical', 'node_modules'), { recursive: true });
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    pin(ctx, 'calendar-ical', 'v6.0.0-rc.2');

    expect(printed.filter((line) => line.includes('paf gen'))).toEqual([]);
  });

  /**
   * A pin written before the refusal would name a framework whose layout this paf cannot copy into the
   * unit, and a changelog printed first would read as though the move had gone ahead.
   */
  test('refuses a framework 3 tag before printing or writing anything', () => {
    const root = repoWith();
    const { ctx, printed } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'mosaic', 'v3.0.0');

    expect(result).toThrow(/^cannot pin v3\.0\.0, which is framework 3 and needs paf 1\.0\.0\. This paf pins framework 4 and later tags/);
    expect(printed).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).toBe(PIN);
  });

  /**
   * Until framework 4 has a release, the newest release is a framework 3 one. latest read it as the
   * target, so a unit on a framework 4 candidate was refused rather than left where it was.
   */
  test('takes latest from the tags paf fills only', () => {
    const root = repoWith(currentUnit('mosaic', 'v4.1.0-rc.27'));
    const { run } = fakeRunner((command, args) => {
      if (args.includes('tag')) {
        return { stdout: 'v3.1.0\nv4.1.0-rc.27\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    });
    const { ctx, printed } = makeContext(root, run);

    pin(ctx, 'mosaic', 'latest');

    expect(printed).toContain('mosaic is already on v4.1.0-rc.27');
  });

  /**
   * paf pin is the one way a unit renamed from paf.json moves off framework 3. A pin that read the old
   * pin strictly would refuse it, and every unit would be stuck on the framework this paf refuses.
   */
  test('moves a unit off a framework 3 pin', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v3.1.0', commit: COMMIT }) });
    const { ctx } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v4.2.0');
  });

  /** Framework 5 keeps framework 4's layout, and refusing it left every unit stuck on 4 until a new paf shipped. */
  test('pins a tag from a later framework', () => {
    const root = repoWith();
    const { ctx } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v5.0.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v5.0.0');
  });

  /** paf 1.0.0 fills framework 3 only, so telling someone on framework 2 to fetch it sent them to a paf that refuses them too. */
  test('names no paf for a framework older than 3', () => {
    const root = repoWith();
    const { ctx } = makeContext(root, tagged.run);

    const result = () => pin(ctx, 'mosaic', 'v2.2.0');

    expect(result).toThrow(/^cannot pin v2\.2\.0, which is framework 2 and older than any paf fills/);
  });

  /** latest is the newest release paf fills, so a framework 5 release is the target over the older framework 4 one. */
  test('takes latest from the newest framework rather than the oldest it fills', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v4.2.0', commit: COMMIT }) });
    const run = fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'watchfaces', 'mosaic', 'node_modules'), { recursive: true });
      }

      if (args.includes('tag')) {
        return { stdout: 'v4.2.0\nv5.0.0\n' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    }).run;
    const { ctx } = makeContext(root, run);

    pin(ctx, 'mosaic', 'latest');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v5.0.0');
  });

  /**
   * The sync after the pin refused the plugin with paf.config.json already naming the new tag, so the file
   * and paf/ disagreed and every sync failed until the file was put back by hand.
   */
  test('refuses a tag without a plugin the unit lists before writing the pin', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v4.1.0', commit: COMMIT, plugins: { frame: {} } }) });
    const { ctx } = makeContext(root, syncingRun(root));

    const result = () => pin(ctx, 'mosaic', 'v4.2.0');

    expect(result).toThrow('the unit lists the plugin frame, which v4.2.0 does not have. It has icons and thumbnails');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8')).framework).toBe('v4.1.0');
  });

  /** A pin that dropped them would lose a unit's plugins the next time it moved, first seen as a missing Playwright on a paf gen. */
  test('keeps the plugins and gen paf.config.json holds', () => {
    const plugins = { icons: { sources: '../../vendor' }, thumbnails: {} };
    const gen = { vibrant: { script: 'core/tools/vibrant/generate-vibrant.ts', after: 'clay' } };
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': JSON.stringify({ framework: 'v4.1.0', commit: COMMIT, plugins, gen }) });
    const { ctx } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8'))).toEqual({ framework: 'v4.2.0', commit: COMMIT, plugins, gen });
  });

  /** paf.config.json was rewritten with only framework and commit, so a $schema or a note in it was lost from a tracked file. */
  test('keeps the other keys paf.config.json holds', () => {
    const root = repoWith({ 'watchfaces/mosaic/paf.config.json': JSON.stringify({ $schema: 'paf.schema.json', framework: 'v4.1.0', commit: COMMIT, note: 'held for the rc' }) });
    const { ctx } = makeContext(root, syncingRun(root));

    pin(ctx, 'mosaic', 'v4.2.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'watchfaces', 'mosaic', 'paf.config.json'), 'utf8'))).toEqual({ $schema: 'paf.schema.json', framework: 'v4.2.0', commit: COMMIT, note: 'held for the rc' });
  });
});

describe('pin a lib', () => {
  /** The lib's settings file, listing two faces under watchfaces/. */
  const LIB_PIN = { framework: 'v9.0.0', commit: COMMIT, faces: ['../../watchfaces/gridlock', '../../watchfaces/sidereel'], plugins: { icons: {} } };

  /** A repo with a lib pinned to v9.0.0 and its two faces. */
  function libRepo(): string {
    return makeTree({
      'libs/panel-kit/paf.lib.json': JSON.stringify(LIB_PIN),
      'libs/panel-kit/package.json': '{ "workspaces": ["paf", "paf/plugins/*"] }',
      'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }',
      'watchfaces/sidereel/pebble.appinfo.json': '{ "name": "sidereel" }',
    });
  }

  /** A runner whose sync after a pin completes in the lib. */
  function libRun(root: string) {
    return fakeRunner((command, args) => {
      if (command === 'npm') {
        fs.mkdirSync(path.join(root, 'libs', 'panel-kit', 'node_modules'), { recursive: true });
      }

      if (args.includes('ls-tree')) {
        return { stdout: 'src/plugins/icons\0' };
      }

      return args.includes('rev-parse') ? { stdout: `${COMMIT}\n` } : undefined;
    }).run;
  }

  /** A pin naming one face of a lib would move every face the lib lists, which nobody asking for one face expects. */
  test('stops on a face in a lib and names the lib to pin', () => {
    const root = libRepo();
    const { ctx } = makeContext(root, libRun(root));

    const result = () => pin(ctx, 'gridlock', 'v9.1.0');

    expect(result).toThrow("gridlock builds on the panel-kit lib's pin, along with sidereel. Pin the lib with paf pin panel-kit v9.1.0, which moves every face it lists");
    expect(JSON.parse(fs.readFileSync(path.join(root, 'libs', 'panel-kit', 'paf.lib.json'), 'utf8'))).toEqual(LIB_PIN);
  });

  /** A lib moved back onto framework 8 would sync a framework that cannot find its faces, which sit outside it. */
  test('refuses a tag before framework 9 for a lib before writing anything', () => {
    const root = libRepo();
    const { ctx } = makeContext(root, libRun(root));

    const result = () => pin(ctx, 'panel-kit', 'v8.0.0');

    expect(result).toThrow(/^cannot pin v8\.0\.0, since panel-kit\/paf\.lib\.json makes panel-kit a lib, and a lib needs framework 9 or later/);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'libs', 'panel-kit', 'paf.lib.json'), 'utf8'))).toEqual(LIB_PIN);
  });

  /** A pin written to a paf.config.json beside the lib's file, or without the faces list, would leave the lib's faces unbuilt. */
  test("writes the lib's pin into paf.lib.json, keeping its faces and settings", () => {
    const root = libRepo();
    const { ctx } = makeContext(root, libRun(root));

    pin(ctx, 'panel-kit', 'v9.1.0');

    expect(JSON.parse(fs.readFileSync(path.join(root, 'libs', 'panel-kit', 'paf.lib.json'), 'utf8'))).toEqual({ ...LIB_PIN, framework: 'v9.1.0' });
    expect(fs.existsSync(path.join(root, 'libs', 'panel-kit', 'paf.config.json'))).toBe(false);
  });
});
