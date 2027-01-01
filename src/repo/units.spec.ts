/**
 * Specs for finding units and the faces in them.
 *
 * Every command starts here. A unit the lookup misses is never synced or built, and a face given to
 * the wrong unit builds against the wrong framework. The shapes worth pinning are the ones the repos
 * really have: a lib with its faces outside it, a face of its own, and a repo that is one face at its
 * root. Each refusal of a lib's list is pinned, since a face listed wrongly builds against the wrong
 * framework or not at all. A family left from paf 2 is refused for its own unit only. A plugin app is
 * pinned too, since a unit holding one that the lookup misses takes a framework too old to build it.
 */
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTree } from '../testing/tree.ts';
import { allFaces, findUnit, findUnits, pluginApps, unitFaces } from './units.ts';

const PIN = '{ "framework": "v4.1.0" }';

/** A lib's settings file listing faces under watchfaces/ by their folders. */
function libPin(...faces: string[]): string {
  return JSON.stringify({ framework: 'v9.0.0', faces: faces.map((face) => `../../watchfaces/${face}`) });
}

/** A repo with a lib and a face of its own, each a unit. */
function repo(): string {
  return makeTree({
    'libs/panel-kit/paf.lib.json': libPin('gridlock', 'sidereel'),
    'libs/panel-kit/src/c/.gitkeep': '',
    'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock-appinfo" }',
    'watchfaces/sidereel/pebble.appinfo.json': '{ "name": "sidereel" }',
    'watchfaces/ide-vscode/paf.config.json': PIN,
    'watchfaces/ide-vscode/pebble.appinfo.json': '{ "name": "ide-vscode" }',
    'watchfaces/notes/readme.md': 'not a unit',
  });
}

describe('findUnits', () => {
  /** Only a folder with a paf.config.json, or a lib's paf.lib.json, is a unit, so a stray folder under watchfaces/ is not synced as one. */
  test('finds each lib under libs/ and each folder under watchfaces/ that holds a paf.config.json', () => {
    const result = findUnits(repo()).map((unit) => unit.rel);

    expect(result).toEqual(['libs/panel-kit', 'watchfaces/ide-vscode']);
  });

  /** A face a lib lists builds on the lib's framework, so taking its folder as a unit as well would sync it a second framework. */
  test("leaves a lib's face out of the units even when it keeps a paf.config.json", () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': libPin('gridlock'),
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
      'watchfaces/gridlock/paf.config.json': '{ "plugins": {} }',
    });

    const result = findUnits(root).map((unit) => unit.rel);

    expect(result).toEqual(['libs/kit']);
  });

  /** A face listed by two libs would build against whichever was found first, and its other lib's specs would run on it too. */
  test('refuses two libs listing the same face', () => {
    const root = makeTree({
      'libs/one/paf.lib.json': libPin('gridlock'),
      'libs/two/paf.lib.json': libPin('gridlock'),
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
    });

    const result = () => findUnits(root);

    expect(result).toThrow('libs/one and libs/two both list watchfaces/gridlock in their paf.lib.json. A face builds against one lib, so take it off the other\'s list');
  });

  /** A paf.lib.json under watchfaces/ would be read as no unit at all, so the lib and its faces would never build. */
  test('refuses a paf.lib.json outside libs/', () => {
    const root = makeTree({ 'watchfaces/kit/paf.lib.json': libPin('gridlock') });

    const result = () => findUnits(root);

    expect(result).toThrow('watchfaces/kit/paf.lib.json sits outside libs/. Move the folder to libs/kit');
  });

  /** A paf.config.json under libs/ would make a unit with no faces list, so its faces would never build. */
  test('refuses a paf.config.json in a folder under libs/', () => {
    const root = makeTree({ 'libs/kit/paf.config.json': PIN });

    const result = () => findUnits(root);

    expect(result).toThrow(/^libs\/kit holds a paf\.config\.json, and a folder under libs\/ is a lib, which keeps its settings and its faces in paf\.lib\.json/);
  });

  /** A repo keeps its apps under watchapps/, and a unit there was never synced or pinned. */
  test('finds units under watchapps/ after the ones under watchfaces/', () => {
    const root = makeTree({ 'watchfaces/mosaic/paf.config.json': PIN, 'watchapps/toolbox/paf.config.json': PIN });

    const result = findUnits(root).map((unit) => unit.rel);

    expect(result).toEqual(['watchfaces/mosaic', 'watchapps/toolbox']);
  });

  /** A repo of plugin apps keeps them under plugins/, and a unit there was never synced, built, or pinned. */
  test('finds units under plugins/ after the ones under watchapps/', () => {
    const root = makeTree({ 'watchapps/toolbox/paf.config.json': PIN, 'plugins/calendar-ical/paf.config.json': PIN, 'watchfaces/mosaic/paf.config.json': PIN });

    const result = findUnits(root).map((unit) => unit.rel);

    expect(result).toEqual(['watchfaces/mosaic', 'watchapps/toolbox', 'plugins/calendar-ical']);
  });

  /** Commands take a unit by its folder's name, so paf pin toolbox with one in each folder moved whichever came first. */
  test('refuses two units with the same name', () => {
    const root = makeTree({ 'watchfaces/toolbox/paf.config.json': PIN, 'watchapps/toolbox/paf.config.json': PIN });

    const result = () => findUnits(root);

    expect(result).toThrow('two units are named toolbox, at watchfaces/toolbox and watchapps/toolbox. Rename one of the folders');
  });

  /**
   * A repo half moved to this paf would sync the units with a paf.config.json and quietly leave the
   * rest on paf 1.0.0's layout, so every unit still holding a paf.json is named and none is found.
   */
  test('names every unit still holding a paf.json and finds none', () => {
    const root = makeTree({
      'watchfaces/ide-vscode/paf.config.json': PIN,
      'watchfaces/mosaic/paf.json': PIN,
      'watchfaces/sketchbook/paf.json': PIN,
    });

    const result = () => findUnits(root);

    expect(result).toThrow('watchfaces/mosaic and watchfaces/sketchbook still have a paf.json, which paf 1.0.0 reads. This paf reads paf.config.json. Move each unit by hand, then delete its paf.json');
  });

  /** A unit renamed by copying its file rather than moving it would sync and keep paf 1.0.0's file beside it. */
  test('names a unit holding both files', () => {
    const root = makeTree({ 'watchfaces/mosaic/paf.config.json': PIN, 'watchfaces/mosaic/paf.json': PIN });

    const result = () => findUnits(root);

    expect(result).toThrow(/^watchfaces\/mosaic still has a paf\.json/);
  });

  /** A name clash thrown mid-walk hid the leftover paf.json, which only showed once the folder was renamed. */
  test('names a leftover paf.json before a name clash', () => {
    const root = makeTree({
      'watchfaces/toolbox/paf.config.json': PIN,
      'watchfaces/toolbox/paf.json': PIN,
      'watchapps/toolbox/paf.config.json': PIN,
    });

    const result = () => findUnits(root);

    expect(result).toThrow(/^watchfaces\/toolbox still has a paf\.json/);
  });

  /** A repo that is one face keeps its paf.config.json at the root, and the root is then the unit. */
  test('takes the repo root as a unit when it holds a paf.config.json', () => {
    const root = makeTree({ 'paf.config.json': PIN, 'pebble.appinfo.json': '{ "name": "lcars-stardate" }' });

    const result = findUnits(root).map((unit) => unit.rel);

    expect(result).toEqual(['.']);
  });
});

describe('unitFaces', () => {
  /** A lib's faces sit outside it, and each is named by its folder, so its appinfo's name plays no part. */
  test('names the faces a lib lists by their folders, with their paths from the lib', () => {
    const result = unitFaces(path.join(repo(), 'libs', 'panel-kit'));

    expect(result).toEqual([{ name: 'gridlock', rel: '../../watchfaces/gridlock' }, { name: 'sidereel', rel: '../../watchfaces/sidereel' }]);
  });

  /** A face list that is not a list of folders would read as a lib with no faces, which builds nothing and passes. */
  test('refuses a faces list that is not a list of folders', () => {
    const root = makeTree({ 'paf.lib.json': '{ "faces": "../../watchfaces/gridlock" }' });

    const result = () => unitFaces(root);

    expect(result).toThrow(/paf\.lib\.json needs a faces list of the folders its faces sit in/);
  });

  /** A face moved or renamed without its lib's list would drop out of every build without a word. */
  test('refuses a listed folder that is not there, naming it', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': libPin('gridlock') });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow('kit/paf.lib.json lists ../../watchfaces/gridlock, which is not there. Fix the path, or take it off the list');
  });

  /** A lib that is also a face would read as the listed faces here and as that one face in the framework's build. */
  test('refuses a lib that holds an appinfo of its own', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': libPin('gridlock'), 'libs/kit/pebble.appinfo.json': '{ "name": "kit" }', 'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }' });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow('kit holds both a paf.lib.json and a pebble.appinfo.json');
  });

  /** An entry reaching the lib or the repo root would name a face .. or the clone's folder, and its spec programs would land outside targets/spec. */
  test.each(['.', '../..'])('refuses a listed folder %s that holds the lib', (entry) => {
    const root = makeTree({ 'libs/kit/paf.lib.json': JSON.stringify({ framework: 'v9.0.0', faces: [entry] }), 'pebble.appinfo.json': '{ "name": "top" }' });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow(`kit/paf.lib.json lists ${entry}, which holds the lib itself`);
  });

  /** A backslash separates folders only on Windows, so the list would pass paf there and stop the framework's build in WSL and CI. */
  test('refuses a listed folder written with backslashes', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': JSON.stringify({ framework: 'v9.0.0', faces: ['..\\..\\watchfaces\\gridlock'] }), 'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }' });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow('Write it with forward slashes');
  });

  /** A listed folder that holds no face, such as its parent, would build nothing for the face meant. */
  test('refuses a listed folder with no appinfo', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': libPin('gridlock'), 'watchfaces/gridlock/src/.gitkeep': '' });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow('kit/paf.lib.json lists ../../watchfaces/gridlock, which holds no pebble.appinfo.json. List the face\'s own folder');
  });

  /** A face in a lib is named by its folder, so two folders of one name would build into one sandbox and one release tag. */
  test('refuses two listed faces with the same folder name', () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': JSON.stringify({ faces: ['../../watchfaces/clock', '../../watchapps/clock'] }),
      'watchfaces/clock/pebble.appinfo.json': '{}',
      'watchapps/clock/pebble.appinfo.json': '{}',
    });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow('kit/paf.lib.json lists ../../watchfaces/clock and ../../watchapps/clock, and a face in a lib is named by its folder, so both would be clock. Rename one of the folders');
  });

  /** Every command reads the lib's settings, so a face's own file, its pin or its plugin settings, would be passed over without a word. */
  test('refuses a listed face that keeps a paf.config.json of its own', () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': libPin('gridlock'),
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
      'watchfaces/gridlock/paf.config.json': PIN,
    });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow(/^\.\.\/\.\.\/watchfaces\/gridlock\/paf\.config\.json is never read, since a face in a lib builds with the lib's framework and settings/);
  });

  /** A family read as no faces would sync and pass with nothing built, so it says how to move to a lib or which paf still reads it. */
  test('refuses a family left from paf 2, saying what to do', () => {
    const root = path.join(makeTree({
      'watchfaces/mosaic/core/.gitkeep': '',
      'watchfaces/mosaic/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }',
    }), 'watchfaces', 'mosaic');

    const result = () => unitFaces(root);

    expect(result).toThrow('mosaic is a family, with gridlock beside its core/, and paf 3.0.0 reads libs instead. Move core/ to libs/mosaic/src and its settings to libs/mosaic/paf.lib.json, list the faces\' folders there under faces, or stay on paf 2.2.1');
  });

  /** A face of its own still holding config/pebble.appinfo.json read as a unit with no faces, so its build said there was no such face. */
  test('refuses a face of its own that keeps its appinfo in config/', () => {
    const root = makeTree({ 'paf.config.json': PIN, 'config/pebble.appinfo.json': '{ "name": "lcars-stardate" }' });

    const result = () => unitFaces(root);

    expect(result).toThrow(/^config\/pebble\.appinfo\.json is where framework 3 keeps an appinfo/);
  });

  /** A lib's face left with its appinfo in config/ would be refused as holding no appinfo, which hides what to move. */
  test("names a lib's face that keeps its appinfo in config/", () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': libPin('gridlock', 'sidereel'),
      'watchfaces/gridlock/pebble.appinfo.json': '{}',
      'watchfaces/sidereel/config/pebble.appinfo.json': '{}',
    });

    const result = () => unitFaces(path.join(root, 'libs', 'kit'));

    expect(result).toThrow(/^\.\.\/\.\.\/watchfaces\/sidereel\/config\/pebble\.appinfo\.json is where framework 3/);
  });

  /** A name that was not a string became the face's name here, while the plugin check named the unit by its folder, so status lost the plugin app mark. */
  test('refuses a face of its own whose appinfo name is not a string', () => {
    const root = makeTree({ 'paf.config.json': PIN, 'pebble.appinfo.json': '{ "name": 42 }' });

    const result = () => unitFaces(root);

    expect(result).toThrow(/needs a name in its pebble\.appinfo\.json/);
  });
});

describe('findUnit', () => {
  /** A face in a lib builds in the lib, so naming the face has to reach the lib's unit. */
  test('finds the lib holding a face by the face name', () => {
    const units = findUnits(repo());

    const result = findUnit(units, 'sidereel').rel;

    expect(result).toBe('libs/panel-kit');
  });
});

describe('allFaces', () => {
  /** A face's name is its build folder and its release tag, so two faces with one name would overwrite each other. */
  test('refuses two faces with the same name', () => {
    const root = makeTree({
      'libs/one/paf.lib.json': JSON.stringify({ faces: ['../../watchfaces/clock'] }),
      'watchfaces/clock/pebble.appinfo.json': '{}',
      'watchfaces/two/paf.config.json': PIN,
      'watchfaces/two/pebble.appinfo.json': '{ "name": "clock" }',
    });

    const result = () => allFaces(findUnits(root));

    expect(result).toThrow(/two faces are named clock/);
  });

  /** A face with a broken appinfo was reported as not existing at all, which sent the user looking for a typo. */
  test('names an unreadable unit when a lookup by face finds nothing', () => {
    const root = makeTree({
      'watchfaces/radar-array/paf.config.json': '{}',
      'watchfaces/radar-array/pebble.appinfo.json': '{ half edited',
    });

    const result = () => findUnit(findUnits(root), 'radar-array-face');

    expect(result).toThrow(/These could not be read: watchfaces\/radar-array: /);
  });

  /** One half-edited appinfo stopped build, gen, and sync for every unit, however unrelated. */
  test('leaves out a unit it cannot read and names it', () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': libPin('gridlock'),
      'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }',
      'watchfaces/sketchbook/paf.config.json': '{}',
      'watchfaces/sketchbook/pebble.appinfo.json': '{ half edited',
    });
    const unreadable: string[] = [];

    const result = allFaces(findUnits(root), unreadable).map((entry) => entry.face.name);

    expect(result).toEqual(['gridlock']);
    expect(unreadable).toEqual([expect.stringMatching(/^watchfaces\/sketchbook: /)]);
  });
});

/** A plugin app's appinfo, which the Pebble SDK marks with projectType. */
const PLUGIN_APPINFO = '{ "name": "calendar-ical", "projectType": "plugin" }';

describe('pluginApps', () => {
  /** A plugin app missed here builds on a framework too old for it, which stops partway with nothing pointing at the pin. */
  test('names a unit that is a plugin app', () => {
    const root = makeTree({ 'paf.config.json': PIN, 'pebble.appinfo.json': PLUGIN_APPINFO });

    const result = pluginApps(root);

    expect(result).toEqual(['calendar-ical']);
  });

  /** A watchface marked as a plugin app would be refused a framework it builds on fine. */
  test('leaves out faces with no projectType or another one', () => {
    const root = makeTree({
      'libs/kit/paf.lib.json': libPin('gridlock', 'sidereel', 'agenda'),
      'watchfaces/gridlock/pebble.appinfo.json': '{ "name": "gridlock" }',
      'watchfaces/sidereel/pebble.appinfo.json': '{ "name": "sidereel", "projectType": "native" }',
      'watchfaces/agenda/pebble.appinfo.json': '{ "name": "agenda-appinfo", "projectType": "plugin" }',
    });

    const result = pluginApps(path.join(root, 'libs', 'kit'));

    expect(result).toEqual(['agenda']);
  });

  /** A plugin app with no name yet slipped past the framework 6 check, and a pin to framework 5 was written. */
  test('names a unit that is a plugin app even when its faces cannot be read', () => {
    const root = makeTree({ 'pebble.appinfo.json': '{ "projectType": "plugin" }' });

    const result = pluginApps(root);

    expect(result).toEqual([path.basename(root)]);
  });

  /** A half-edited watchface appinfo is named by whatever reads the faces, so its unit must not be refused as a plugin app. */
  test('counts a face whose appinfo cannot be read as not a plugin app', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': libPin('gridlock'), 'watchfaces/gridlock/pebble.appinfo.json': '{ "name": ' });

    const result = pluginApps(path.join(root, 'libs', 'kit'));

    expect(result).toEqual([]);
  });

  /** A plugin app half-edited on a pin before framework 6 slipped past the check and stopped partway in an old framework's build. */
  test('counts an appinfo that cannot be read but still sets the plugin projectType as a plugin app', () => {
    const root = makeTree({ 'libs/kit/paf.lib.json': libPin('calendar-ical'), 'watchfaces/calendar-ical/pebble.appinfo.json': '{ "name": "calendar-ical", "projectType": "plugin", ' });

    const result = pluginApps(path.join(root, 'libs', 'kit'));

    expect(result).toEqual(['calendar-ical']);
  });
});
