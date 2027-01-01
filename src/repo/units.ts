/**
 * Finding the units in a face repo, and the faces in each.
 *
 * A unit is a folder paf gives its own framework: a face with a paf.config.json, at the repo root or in a
 * folder straight under watchfaces/, watchapps/, or plugins/, or a lib, a folder straight under libs/ with
 * a paf.lib.json. The three face folders only sort faces from apps and plugin apps, and a unit in any of
 * them is laid out the same. Each unit keeps its own copy of the framework, its own package.json, and its
 * own node_modules, so it works like a small repo.
 *
 * A lib holds code its faces share, and lists them in its paf.lib.json. They sit wherever the list says,
 * usually under watchfaces/, and build against the lib's framework, so a listed face is never a unit of
 * its own. A face in a lib is named by its folder, and a face of its own by its appinfo.
 *
 * A plugin app is a Pebble app plugin with no watch code. paf finds it the way it finds any face, by its
 * appinfo, and only tells it apart to say so in status, to pass over it in a dev build of every face,
 * and to keep it off a framework too old to build it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { messageOf } from '../shared/errors.ts';
import { isObject } from '../shared/json.ts';
import { inSentence } from '../shared/words.ts';
import { CONFIG_FILE, LIB_FILE, PLUGIN_APP_MIN_MAJOR, isLib } from '../unit/config.ts';

/** The unit file paf 1.0.0 reads, which a unit moving to this paf renames by hand. */
const OLD_CONFIG_FILE = 'paf.json';

/** The appinfo that makes a folder a face, which sits at the face's own root. */
export const APPINFO_REL = 'pebble.appinfo.json';

/** Where framework 3 keeps a face's appinfo, which a unit moving to framework 4 moves up a folder. */
const OLD_APPINFO_REL = 'config/pebble.appinfo.json';

/** The folder under a repo root that holds libs. */
const LIBS_FOLDER = 'libs';

/** The folders under a repo root that hold units, in the order they are walked. */
const UNIT_FOLDERS = [LIBS_FOLDER, 'watchfaces', 'watchapps', 'plugins'];

/** The appinfo `projectType` that makes a face a plugin app, spelled as the Pebble SDK spells it. */
const PLUGIN_PROJECT_TYPE = 'plugin';

/**
 * One unit: its folder, that folder relative to the repo root, the name commands call it by, and how
 * messages refer to it, which for the repo root is its name rather than a lone dot.
 */
export type Unit = {
  dir: string;
  rel: string;
  name: string;
  where: string;
};

/**
 * One face: its name, and its folder relative to its unit, with forward slashes. That is `.` for a unit
 * that is the face, and the listed path, such as ../../watchfaces/my-face, for a face in a lib.
 */
export type Face = {
  name: string;
  rel: string;
};

/**
 * Every unit in a repo, the root first and then the folders under libs/, watchfaces/, watchapps/, and
 * plugins/, each by name.
 *
 * Commands take a unit by its folder's name, so two units with one name, one in each folder, are
 * refused rather than leaving a pin or a sync to pick one of them. A paf.json anywhere a unit can sit
 * stops every command and names each one, since a repo half on paf 1.0.0's file would sync some units
 * and not others. A folder holding both files is named too, so a half-moved unit is caught. A folder a
 * lib lists is the lib's face rather than a unit, and two libs listing one folder are refused, since the
 * face could only build against one of them.
 *
 * @param root The repo root.
 * @return The units.
 */
export function findUnits(root: string): Unit[] {
  const units: Unit[] = [];
  const unmoved: string[] = [];
  const misplaced: string[] = [];
  const rootName = path.basename(path.resolve(root));

  if (fs.existsSync(path.join(root, OLD_CONFIG_FILE))) {
    unmoved.push(rootName);
  }

  if (fs.existsSync(path.join(root, LIB_FILE))) {
    misplaced.push(`${rootName}/${LIB_FILE} sits at the repo root, and a lib is a folder of its own under ${LIBS_FOLDER}/. Move it to ${LIBS_FOLDER}/<name>/${LIB_FILE} with the lib's code`);
  }

  if (fs.existsSync(path.join(root, CONFIG_FILE))) {
    units.push({ dir: root, rel: '.', name: rootName, where: rootName });
  }

  for (const folder of UNIT_FOLDERS) {
    const dir = path.join(root, folder);
    const entries = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];

    for (const entry of entries.filter((item) => item.isDirectory()).sort((first, second) => first.name.localeCompare(second.name))) {
      const rel = `${folder}/${entry.name}`;
      const unitDir = path.join(dir, entry.name);

      if (fs.existsSync(path.join(unitDir, OLD_CONFIG_FILE))) {
        unmoved.push(rel);
      }

      const lib = isLib(unitDir);

      // under libs/ only a paf.lib.json makes a unit, and anywhere else only a paf.config.json does, so a
      // file in the wrong place is named rather than read as the other kind
      if (folder === LIBS_FOLDER && fs.existsSync(path.join(unitDir, CONFIG_FILE))) {
        misplaced.push(`${rel} holds a ${CONFIG_FILE}, and a folder under ${LIBS_FOLDER}/ is a lib, which keeps its settings and its faces in ${LIB_FILE}. Rename it to ${LIB_FILE} and list the faces, or move the folder out of ${LIBS_FOLDER}/`);
        continue;
      }

      if (folder !== LIBS_FOLDER && lib) {
        misplaced.push(`${rel}/${LIB_FILE} sits outside ${LIBS_FOLDER}/. Move the folder to ${LIBS_FOLDER}/${entry.name}`);
        continue;
      }

      if (!(lib || fs.existsSync(path.join(unitDir, CONFIG_FILE)))) {
        continue;
      }

      units.push({ dir: unitDir, rel, name: entry.name, where: rel });
    }
  }

  if (unmoved.length) {
    throw new Error(`${inSentence(unmoved)} still ${unmoved.length === 1 ? 'has' : 'have'} a paf.json, which paf 1.0.0 reads. This paf reads paf.config.json. Move each unit by hand, then delete its paf.json`);
  }

  if (misplaced.length) {
    throw new Error(misplaced.join('. '));
  }

  // a listed face's folder holds a face's own files, so any paf.config.json it keeps is the lib's to refuse
  const listedBy = new Map<string, Unit>();

  for (const unit of units.filter((each) => isLib(each.dir))) {
    for (const rel of listedFolders(unit.dir, false)) {
      const face = path.resolve(unit.dir, rel);

      // an entry holding the lib is refused once the lib's faces are read, and dropping the units it
      // reaches here would hide the lib, or the repo root, before that
      if (!path.relative(face, unit.dir).startsWith('..')) {
        continue;
      }

      const first = listedBy.get(face);

      if (first && first !== unit) {
        throw new Error(`${first.rel} and ${unit.rel} both list ${path.relative(root, face).split(path.sep).join('/')} in their ${LIB_FILE}. A face builds against one lib, so take it off the other's list`);
      }

      listedBy.set(face, unit);
    }
  }

  const kept = units.filter((unit) => !listedBy.has(path.resolve(unit.dir)));

  // a clash is only looked for once the walk is done, so a leftover paf.json is named first, and a face
  // a lib lists is not a unit to clash with
  for (const [index, unit] of kept.entries()) {
    const other = kept.slice(0, index).find((each) => each.name === unit.name);

    if (other) {
      throw new Error(`two units are named ${unit.name}, at ${other.where} and ${unit.rel}. Rename one of the folders`);
    }
  }

  return kept;
}

/**
 * The folders a lib lists in its paf.lib.json, from the lib with forward slashes, or none for a unit that
 * is not a lib.
 *
 * @param dir The unit's folder.
 * @param strict Whether a list that cannot be read is refused, rather than read as none for a caller that
 *   only looks.
 * @return The listed folders, as the file gives them but tidied, such as ../../watchfaces/my-face.
 */
function listedFolders(dir: string, strict = true): string[] {
  if (!isLib(dir)) {
    return [];
  }

  const file = `${path.basename(path.resolve(dir))}/${LIB_FILE}`;
  let faces: unknown;

  try {
    const data: unknown = JSON.parse(fs.readFileSync(path.join(dir, LIB_FILE), 'utf8'));

    faces = isObject(data) ? data.faces : undefined;
  } catch (error) {
    if (!strict) {
      return [];
    }

    throw new Error(`${file} could not be read. ${messageOf(error)}`, { cause: error });
  }

  if (!Array.isArray(faces) || faces.some((face) => typeof face !== 'string' || !face)) {
    if (!strict) {
      return [];
    }

    throw new Error(`${file} needs a faces list of the folders its faces sit in, from the lib, such as { "faces": ["../../watchfaces/my-face"] }`);
  }

  // a backslash only separates folders on Windows, so the same list would find the face there and not in
  // WSL or CI, where the framework's build reads it
  const slashed = faces.find((face: string) => face.includes('\\'));

  if (slashed !== undefined) {
    if (!strict) {
      return [];
    }

    throw new Error(`${file} lists ${slashed}. Write it with forward slashes, so it is found on every system`);
  }

  return faces.map((face: string) => path.posix.normalize(face).replace(/\/+$/, ''));
}

/**
 * The faces a lib lists, each checked: the folder has to be there and hold an appinfo, no two can share a
 * folder name, which is what names them, and none can keep a paf.config.json of its own.
 */
function libFaces(dir: string): Face[] {
  const file = `${path.basename(path.resolve(dir))}/${LIB_FILE}`;
  const faces: Face[] = [];

  if (fs.existsSync(path.join(dir, APPINFO_REL))) {
    throw new Error(`${path.basename(path.resolve(dir))} holds both a ${LIB_FILE} and a ${APPINFO_REL}. A lib's faces sit in folders of their own, so move the face out and list its folder`);
  }

  for (const rel of listedFolders(dir)) {
    const faceDir = path.resolve(dir, rel);
    // named by the folder the entry reaches, as the framework names it, so an entry such as ../face/ or
    // ./../face names the same face on both sides
    const name = path.basename(faceDir);

    // a listed folder holding the lib would make the lib its own face, or the repo root a face of the lib
    if (!path.relative(faceDir, dir).startsWith('..')) {
      throw new Error(`${file} lists ${rel}, which holds the lib itself. List the folder of each face the lib builds`);
    }

    if (!fs.existsSync(faceDir) || !fs.statSync(faceDir).isDirectory()) {
      throw new Error(`${file} lists ${rel}, which is not there. Fix the path, or take it off the list`);
    }

    if (!fs.existsSync(path.join(faceDir, APPINFO_REL))) {
      throw new Error(`${file} lists ${rel}, which holds no ${APPINFO_REL}. List the face's own folder`);
    }

    const same = faces.find((face) => face.name === name);

    if (same) {
      throw new Error(`${file} lists ${same.rel} and ${rel}, and a face in a lib is named by its folder, so both would be ${name}. Rename one of the folders`);
    }

    // every command reads the lib's settings file, so one left in the face's folder would be passed over
    // without a word, its pin and its plugin settings alike
    if (fs.existsSync(path.join(faceDir, CONFIG_FILE))) {
      throw new Error(`${rel}/${CONFIG_FILE} is never read, since a face in a lib builds with the lib's framework and settings. Move what it sets into ${file} and delete it, or take the face off ${file} to give it a unit of its own`);
    }

    faces.push({ name, rel });
  }

  return faces.sort((first, second) => first.name.localeCompare(second.name));
}

/**
 * Says what to do with a family, a unit with its shared code in core/ and its faces in folders beside it,
 * which paf 2 read and this paf does not. Null for a unit that is not one.
 */
function familyProblem(dir: string): string | null {
  if (isLib(dir) || !fs.existsSync(path.join(dir, 'core'))) {
    return null;
  }

  const faces = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, APPINFO_REL)))
    .map((entry) => entry.name)
    .sort();

  if (faces.length === 0) {
    return null;
  }

  const name = path.basename(path.resolve(dir));

  return `${name} is a family, with ${inSentence(faces)} beside its core/, and paf 3.0.0 reads libs instead. Move core/ to ${LIBS_FOLDER}/${name}/src and its settings to ${LIBS_FOLDER}/${name}/${LIB_FILE}, list the faces' folders there under faces, or stay on paf 2.2.1`;
}

/**
 * The name a lib's shared C is included under, as in `#include "<name>/..."`, which is the lib's folder
 * name, the same one the framework's build stages it as.
 *
 * The name becomes a folder in a build and a string in the framework's generated wscript, so a slash or a
 * leading dot would put the C somewhere else and a quote, a backslash, or a control character would break
 * the string. The framework refuses the same names.
 *
 * @param dir The lib's folder.
 * @return The name.
 */
export function libName(dir: string): string {
  const name = path.basename(path.resolve(dir));

  // eslint-disable-next-line no-control-regex
  if (!name || name.startsWith('.') || /["'\\/\x00-\x1f]/.test(name)) {
    throw new Error(`the lib name "${name}" cannot start with a dot or hold a quote, a slash, or a backslash. Rename the lib's folder`);
  }

  return name;
}

/**
 * Names any face in a unit that still keeps its appinfo in config/. Left alone such a face would not
 * count as one, so its unit would read as holding none, and sync, check, and test would pass without it.
 *
 * @param dir The unit's folder.
 * @param from The folder each file is named from, for a message that does not name the unit already.
 * @param folders The folders a lib lists, when the caller has them already.
 * @return What to move, or null when every face's appinfo is at its own root.
 */
export function oldAppinfoProblem(dir: string, from = '', folders: string[] = listedFolders(dir, false)): string | null {
  const left = [OLD_APPINFO_REL, ...folders.map((name) => `${name}/${OLD_APPINFO_REL}`)]
    .filter((rel) => fs.existsSync(path.join(dir, rel)))
    .map((rel) => path.posix.join(from, rel))
    .sort();

  if (left.length === 0) {
    return null;
  }

  return `${inSentence(left)} ${left.length === 1 ? 'is' : 'are'} where framework 3 keeps an appinfo. Move each up a folder, beside the face's src/, since framework 4 finds a face by the ${APPINFO_REL} at its own root`;
}

/**
 * The name a unit that is a face takes from its appinfo. A face in a lib is named by its folder.
 * unitFaces and pluginApps both name such a unit through this, so a plugin app is always found among the
 * faces under the same name.
 *
 * @param appinfo The unit's appinfo, or null when it could not be read.
 * @return The name, or null when the appinfo gives none as a string.
 */
function ownName(appinfo: Record<string, unknown> | null): string | null {
  return typeof appinfo?.name === 'string' && appinfo.name ? appinfo.name : null;
}

/**
 * The faces in a unit, by name: the unit itself for a face of its own, or the faces a lib lists. A family
 * left from paf 2 is refused with what to do about it, and only its own unit stops.
 *
 * @param dir The unit's folder.
 * @return The faces, ordered by name.
 */
export function unitFaces(dir: string): Face[] {
  const lib = isLib(dir);
  const old = oldAppinfoProblem(dir, '', lib ? listedFolders(dir) : []);

  if (old) {
    throw new Error(old);
  }

  if (lib) {
    return libFaces(dir);
  }

  if (fs.existsSync(path.join(dir, APPINFO_REL))) {
    const appinfo: unknown = JSON.parse(fs.readFileSync(path.join(dir, APPINFO_REL), 'utf8'));
    const name = ownName(isObject(appinfo) ? appinfo : null);

    if (!name) {
      throw new Error(`the face at ${dir} needs a name in its ${APPINFO_REL}`);
    }

    return [{ name, rel: '.' }];
  }

  const family = familyProblem(dir);

  if (family) {
    throw new Error(family);
  }

  return [];
}

// a half-edited appinfo that still sets the plugin projectType, matched in its text since it cannot be parsed
const PLUGIN_PROJECT_TYPE_TEXT = /"projectType"\s*:\s*"plugin"/;

/**
 * Reads one face's appinfo for the plugin check. An appinfo that is not JSON counts as a plugin app when
 * its text still sets the plugin projectType, and as not one otherwise.
 */
function readForPluginCheck(file: string): { app: boolean; appinfo: Record<string, unknown> | null } {
  let text: string;

  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { app: false, appinfo: null };
  }

  try {
    const appinfo: unknown = JSON.parse(text);

    return isObject(appinfo) ? { app: appinfo.projectType === PLUGIN_PROJECT_TYPE, appinfo } : { app: false, appinfo: null };
  } catch {
    return { app: PLUGIN_PROJECT_TYPE_TEXT.test(text), appinfo: null };
  }
}

/**
 * The faces in a unit that are plugin apps, known by `"projectType": "plugin"` in their appinfo, and
 * named as unitFaces names them. It reads the appinfos itself rather than through unitFaces, so a face
 * with no name yet still counts, named by its unit's folder, and finding a face by name stays a check
 * that its appinfo is there.
 *
 * An appinfo that is not JSON counts as a plugin app when its text still sets `"projectType": "plugin"`,
 * so a half-edited plugin app on a pin before framework 6 is still refused. Any other broken appinfo
 * counts as not one, so a half-edited watchface never has its unit refused as a plugin app. paf build
 * reads each face's appinfo as it reaches that face, so a broken one fails that face's build and the
 * others go on.
 *
 * @param dir The unit's folder.
 * @return The plugin apps' names, ordered by name.
 */
export function pluginApps(dir: string): string[] {
  if (!isLib(dir) && fs.existsSync(path.join(dir, APPINFO_REL))) {
    const own = readForPluginCheck(path.join(dir, APPINFO_REL));

    return own.app ? [ownName(own.appinfo) ?? path.basename(path.resolve(dir))] : [];
  }

  // a list that cannot be read holds none as far as this goes, so status and doctor carry on past it
  // and the command that reads its faces names it
  return listedFolders(dir, false)
    .filter((rel) => readForPluginCheck(path.join(dir, rel, APPINFO_REL)).app)
    .map((rel) => path.basename(path.resolve(dir, rel)))
    .sort((first, second) => first.localeCompare(second));
}

/**
 * Says why a unit's plugin apps cannot take a framework before 6, for a message that has already named
 * the tag.
 *
 * @param apps The unit's plugin apps.
 * @return Such as "calendar-ical is a plugin app, and plugin apps need framework 6 or later".
 */
export function pluginAppsNeed(apps: string[]): string {
  return `${inSentence(apps)} ${apps.length === 1 ? 'is a plugin app' : 'are plugin apps'}, and plugin apps need framework ${PLUGIN_APP_MIN_MAJOR} or later`;
}

/** A face and the unit holding it. */
export type Located = {
  unit: Unit;
  face: Face;
};

/**
 * Every face in the repo, each with its unit. Two faces with one name are refused, since a face's name
 * is its build folder and its release tag.
 *
 * @param units The repo's units.
 * @param unreadable Collects a line for each unit whose faces could not be read.
 * @return The faces, in unit order.
 */
export function allFaces(units: Unit[], unreadable: string[] = []): Located[] {
  // a unit whose appinfo cannot be read is left out and named, so one half-edited file never stops
  // work on every other unit
  const found = units.flatMap((unit) => {
    try {
      return unitFaces(unit.dir).map((face) => ({ unit, face }));
    } catch (error) {
      unreadable.push(`${unit.rel}: ${messageOf(error)}`);
      return [];
    }
  });
  const seen = new Map<string, string>();

  for (const { unit, face } of found) {
    const first = seen.get(face.name);

    if (first) {
      throw new Error(`two faces are named ${face.name}, in ${first} and ${unit.rel}. A face's name has to be unique in the repo`);
    }

    seen.set(face.name, unit.rel);
  }

  return found;
}

/**
 * The face with a name, and its unit.
 *
 * @param units The repo's units.
 * @param name The face's name.
 * @return The face and its unit.
 */
export function findFace(units: Unit[], name: string): Located {
  const unreadable: string[] = [];
  const match = allFaces(units, unreadable).find((entry) => entry.face.name === name);

  if (!match) {
    throw new Error(`no face called ${name}. Run paf status for the faces here${unreadable.length ? `. These could not be read: ${unreadable.join('. ')}` : ''}`);
  }

  return match;
}

/**
 * The unit a name means: a unit by its own name, or the unit holding a face by that name.
 *
 * @param units The repo's units.
 * @param name A unit's or a face's name.
 * @return The unit.
 */
export function findUnit(units: Unit[], name: string): Unit {
  const byName = units.find((unit) => unit.name === name);

  if (byName) {
    return byName;
  }

  const unreadable: string[] = [];
  const byFace = allFaces(units, unreadable).find((entry) => entry.face.name === name);

  if (!byFace) {
    throw new Error(`no unit or face called ${name}. Run paf status for the units here${unreadable.length ? `. These could not be read: ${unreadable.join('. ')}` : ''}`);
  }

  return byFace.unit;
}
