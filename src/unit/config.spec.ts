/**
 * Specs for reading a unit's paf.config.json, and for the framework tags a unit can take.
 *
 * The file carries the unit's plugins and its own generators as well as its pin, and a shape paf cannot
 * use has to stop with the file named, rather than fail later inside a command that reads it. A unit
 * holding a plugin app only takes framework 6 or later, so latest has to keep to the tags above that
 * floor, candidates included while framework 6 has no release. A lib reads the same way from its
 * paf.lib.json, and only takes framework 9 or later, since an older framework cannot find its faces.
 */
import { describe, expect, test } from 'vitest';
import { makeTree } from '../testing/tree.ts';
import { floorFor, latestTag, readConfig, readConfigIfSet } from './config.ts';

describe('readConfig', () => {
  /** A generator with nothing to run would only fail inside paf gen <face> all, as a run of node with no file. */
  test('refuses a gen entry with no script, naming the file', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', gen: { vibrant: { after: 'clay' } } }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/paf\.config\.json gives the vibrant generator no script/);
  });

  /** paf gen <face> all reads all as every generator, so the unit's own all could never run alone. */
  test('refuses a generator called all', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', gen: { all: { script: 'all.ts' } } }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/names a generator all/);
  });

  /** Every generator goes to node, so a shell script would only fail inside node with an error about its own syntax. */
  test('refuses a generator script that is not .ts', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', gen: { vibrant: { script: 'core/tools/vibrant.sh' } } }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/gives the vibrant generator the script core\/tools\/vibrant\.sh, and paf only runs \.ts scripts/);
  });

  /** Plugins listed as an array lose their settings and their order means nothing, so the file is refused rather than read. */
  test('refuses plugins that are not a map of names to settings', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', plugins: ['icons'] }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/paf\.config\.json has a plugins that is not a map/);
  });

  /** A pin to a tag that is not a version would pass a check on the major alone and copy whatever that tag holds. */
  test('refuses a pin that is not a framework version tag', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'framework-3-final' }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/pins framework-3-final, which is not a framework version tag/);
  });

  /** JSON puts a key made only of digits first, so a plugin named 2 would run before the ones listed above it. */
  test('refuses a plugin name made only of digits', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', plugins: { icons: {}, 2: {} } }) });

    const result = () => readConfig(root);

    expect(result).toThrow(/names a plugin 2\. A name made only of digits loses its place in the order/);
  });

  /** A generator named __proto__ became the map's prototype, so it vanished from the list with no error. */
  test('refuses a generator named __proto__', () => {
    const root = makeTree({ 'paf.config.json': '{ "framework": "v4.1.0", "gen": { "__proto__": { "script": "core/x.ts" } } }' });

    const result = () => readConfig(root);

    expect(result).toThrow(/names a generator __proto__/);
  });

  /** The order the file lists plugins in is the order their generators run, so it has to survive the read. */
  test('keeps the plugins in the order the file lists them', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v4.1.0', plugins: { thumbnails: {}, icons: { sources: 'vendor' } } }) });

    const result = Object.keys(readConfig(root).plugins);

    expect(result).toEqual(['thumbnails', 'icons']);
  });
});

describe('a lib', () => {
  /** A lib synced onto framework 8 would hold a framework that reads its folder as the face, so it finds none of its faces. */
  test('refuses a pin before framework 9, naming paf.lib.json', () => {
    const root = makeTree({ 'kit/paf.lib.json': JSON.stringify({ framework: 'v8.0.0', faces: [] }) });

    const result = () => readConfig(`${root}/kit`);

    expect(result).toThrow('kit/paf.lib.json pins v8.0.0, which is framework 8, and a lib needs framework 9 or later. Move it with paf pin kit <tag>');
  });

  /** A lib keeps its plugins in paf.lib.json, and reading paf.config.json instead would sync it with none. */
  test('reads its settings from paf.lib.json', () => {
    const root = makeTree({ 'paf.lib.json': JSON.stringify({ framework: 'v9.0.0', faces: [], plugins: { icons: {} } }) });

    const result = Object.keys(readConfig(root).plugins);

    expect(result).toEqual(['icons']);
  });

  /** latest for a lib has to be a framework 9 tag, or pin latest would write a pin the sync straight after refuses. */
  test('takes latest from framework 9 on', () => {
    const result = latestTag(['v8.0.0', 'v9.0.0-rc.1'], floorFor([], true));

    expect(result).toBe('v9.0.0-rc.1');
  });
});

describe('readConfigIfSet', () => {
  /** paf pin is how a unit renamed from paf.json moves off framework 3, so reading its old pin for the move must not refuse it. */
  test('reads a framework 3 pin for a pin to move it', () => {
    const root = makeTree({ 'paf.config.json': JSON.stringify({ framework: 'v3.0.0' }) });

    const result = readConfigIfSet(root)?.framework;

    expect(result).toBe('v3.0.0');
  });
});

describe('latestTag', () => {
  /**
   * Framework 6 is tried on candidates before it has a release, and latest read the framework 5 release,
   * so a plugin app was refused its own latest and status pointed it at a tag it cannot take.
   */
  test('takes the newest framework 6 candidate from a plugin app floor', () => {
    const result = latestTag(['v5.0.0', 'v6.0.0-rc.1', 'v6.0.0-rc.2'], floorFor(['calendar-ical']));

    expect(result).toBe('v6.0.0-rc.2');
  });

  /** A watchface moved onto a framework 6 candidate by latest would leave a release for a build nobody has tried. */
  test('takes the newest release for a unit with no plugin app', () => {
    const result = latestTag(['v5.0.0', 'v6.0.0-rc.1'], floorFor([]));

    expect(result).toBe('v5.0.0');
  });
});
