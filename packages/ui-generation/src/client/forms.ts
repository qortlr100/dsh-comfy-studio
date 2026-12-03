// The pure side of the two request dialogs (speech, image): the places the catalog offers, the
// form's blank state, the params and inputs a form turns into, and the picker lists. No React.
// The server checks everything again (`operation/check`); this keeps the obvious mistakes from
// being sent and builds exactly the params `speech.synthesize` and `image.generate` take.

import type { WireCatalogEntry, WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { ImageFacts, SpeechFacts } from "@cs/catalog/types";
import { IMAGE_LIMITS } from "@cs/image/types";
import { SPEECH_LIMITS } from "@cs/speech/types";
import type { MediaPickerItem } from "@cs/ui-kit";
import type {} from "@cs/character/types";
import type {} from "@cs/location/types";
import type {} from "@cs/style/types";

/** One `speech` or `image` entry of the catalog, ready for a select. */
export interface PlaceChoice<F> {
  /** The select's value: the entry's key as JSON. */
  readonly value: string;
  readonly key: { readonly provider: string; readonly target: string };
  readonly label: string;
  /** What the entry reported about itself; null when its server did not answer. */
  readonly facts: F | null;
  readonly problem: string | null;
}

/** A project entity a lineage pick can name. */
export interface Named {
  readonly id: string;
  readonly name: string;
}

/** The project's entities a request may cite as lineage; a kind whose slice is absent is null. */
export interface LineageSources {
  readonly characters: readonly Named[] | null;
  readonly locations: readonly Named[] | null;
  readonly styles: readonly Named[] | null;
}

/**
 * @param facts - an entry's facts.
 * @returns whether they are the facts of a `speech` entry.
 */
export function isSpeechFacts(facts: unknown): facts is SpeechFacts {
  return typeof facts === "object" && facts !== null && "voices" in facts && "formats" in facts;
}

/**
 * @param facts - an entry's facts.
 * @returns whether they are the facts of an `image` entry.
 */
export function isImageFacts(facts: unknown): facts is ImageFacts {
  return typeof facts === "object" && facts !== null && "models" in facts && "sizes" in facts;
}

/**
 * @param key - an entry's key.
 * @returns the string a `Select` carries for it.
 */
function placeValue(key: { provider: string; target: string }): string {
  return JSON.stringify([key.provider, key.target]);
}

/**
 * @param catalog - the catalog; null before the first read.
 * @returns the `speech` entries, in the catalog's order.
 */
export function speechChoices(
  catalog: readonly WireCatalogEntry[] | null,
): PlaceChoice<SpeechFacts>[] {
  const choices: PlaceChoice<SpeechFacts>[] = [];
  for (const entry of catalog ?? []) {
    if (entry.primitive !== "speech") continue;
    const key = { provider: entry.provider, target: entry.target };
    const facts = isSpeechFacts(entry.facts) ? entry.facts : null;
    choices.push({
      value: placeValue(key),
      key,
      label: facts?.label ?? `${entry.provider}/${entry.target}`,
      facts,
      problem: entry.problem,
    });
  }
  return choices;
}

/**
 * @param catalog - the catalog; null before the first read.
 * @returns the `image` entries, in the catalog's order.
 */
export function imageChoices(
  catalog: readonly WireCatalogEntry[] | null,
): PlaceChoice<ImageFacts>[] {
  const choices: PlaceChoice<ImageFacts>[] = [];
  for (const entry of catalog ?? []) {
    if (entry.primitive !== "image") continue;
    const key = { provider: entry.provider, target: entry.target };
    const facts = isImageFacts(entry.facts) ? entry.facts : null;
    choices.push({
      value: placeValue(key),
      key,
      label: facts?.label ?? `${entry.provider}/${entry.target}`,
      facts,
      problem: entry.problem,
    });
  }
  return choices;
}

/**
 * @param choices - the places.
 * @param chosen - the select's value, or null for none made yet.
 * @returns the place the form is for: the chosen one, else the only one; null when there is none to take.
 */
export function placeOf<F>(
  choices: readonly PlaceChoice<F>[],
  chosen: string | null,
): PlaceChoice<F> | null {
  const found = choices.find((choice) => choice.value === chosen);
  if (found !== undefined) return found;
  return choices.length === 1 ? (choices[0] ?? null) : null;
}

/**
 * @param text - a text.
 * @returns its length in code points, as the server counts it.
 */
export function pointCount(text: string): number {
  return Array.from(text).length;
}

// ---------------------------------------------------------------------------------------------
// Speech

/** The speech form. A blank optional field is left out of the request. */
export interface SpeechForm {
  place: string | null;
  text: string;
  voice: string;
  speed: number | null;
  format: string | null;
  label: string;
  characters: readonly string[];
}

export const EMPTY_SPEECH_FORM: SpeechForm = {
  place: null,
  text: "",
  voice: "",
  speed: null,
  format: null,
  label: "",
  characters: [],
};

/**
 * @param form - the form.
 * @param place - the place it is for; null when none is chosen.
 * @returns whether the form can be sent: a place, a text within the limit and a voice.
 */
export function speechReady(form: SpeechForm, place: PlaceChoice<SpeechFacts> | null): boolean {
  if (place === null) return false;
  const text = form.text.trim();
  return (
    text !== "" &&
    pointCount(form.text) <= SPEECH_LIMITS.textChars &&
    form.voice.trim() !== "" &&
    pointCount(form.voice.trim()) <= SPEECH_LIMITS.voiceChars &&
    pointCount(form.label.trim()) <= SPEECH_LIMITS.labelChars
  );
}

/**
 * Turn the form into the params of `speech.synthesize`.
 * @param form - the form.
 * @param place - the place it is for.
 * @returns the params; a speed is sent only to a place that takes one.
 */
export function speechParams(
  form: SpeechForm,
  place: PlaceChoice<SpeechFacts>,
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    text: form.text,
    voice: form.voice.trim(),
    target: { provider: place.key.provider, target: place.key.target },
  };
  if (form.speed !== null && place.facts !== null && place.facts.speedRange !== null) {
    params["speed"] = form.speed;
  }
  if (form.format !== null) params["format"] = form.format;
  const label = form.label.trim();
  if (label !== "") params["label"] = label;
  if (form.characters.length > 0) params["characters"] = [...form.characters];
  return params;
}

// ---------------------------------------------------------------------------------------------
// Image

/** The image form. A blank optional field is left out of the request. */
export interface ImageForm {
  place: string | null;
  prompt: string;
  model: string | null;
  size: string | null;
  quality: string | null;
  background: string | null;
  format: string | null;
  count: number;
  label: string;
  images: readonly string[];
  mask: string | null;
  characters: readonly string[];
  locations: readonly string[];
  styles: readonly string[];
}

export const EMPTY_IMAGE_FORM: ImageForm = {
  place: null,
  prompt: "",
  model: null,
  size: null,
  quality: null,
  background: null,
  format: null,
  count: 1,
  label: "",
  images: [],
  mask: null,
  characters: [],
  locations: [],
  styles: [],
};

/**
 * @param facts - a place's facts; null when unknown.
 * @returns the most images one request may ask for.
 */
export function maxImageCount(facts: ImageFacts | null): number {
  return Math.max(1, Math.min(facts?.maxCount ?? 1, IMAGE_LIMITS.maxCount));
}

/**
 * @param facts - a place's facts; null when unknown.
 * @returns the most reference images one request may carry; 0 when the place does not edit.
 */
export function maxReferenceImages(facts: ImageFacts | null): number {
  if (facts === null || !facts.supportsEdit) return 0;
  return Math.max(0, Math.min(facts.maxInputImages, IMAGE_LIMITS.maxInputImages));
}

/**
 * @param form - the form.
 * @param place - the place it is for; null when none is chosen.
 * @returns whether the form can be sent: a place and a prompt within the limit.
 */
export function imageReady(form: ImageForm, place: PlaceChoice<ImageFacts> | null): boolean {
  if (place === null) return false;
  return (
    form.prompt.trim() !== "" &&
    pointCount(form.prompt) <= IMAGE_LIMITS.promptChars &&
    pointCount(form.label.trim()) <= IMAGE_LIMITS.labelChars
  );
}

/**
 * Turn the form into the params and inputs of `image.generate`.
 * @param form - the form.
 * @param place - the place it is for.
 * @returns the call; a mask goes only with a reference image, and references only to a place that edits.
 */
export function imageCall(
  form: ImageForm,
  place: PlaceChoice<ImageFacts>,
): { params: Record<string, unknown>; inputs: { role: string; ref: string }[] } {
  const params: Record<string, unknown> = {
    prompt: form.prompt,
    target: { provider: place.key.provider, target: place.key.target },
  };
  if (form.model !== null) params["model"] = form.model;
  if (form.size !== null) params["size"] = form.size;
  if (form.quality !== null) params["quality"] = form.quality;
  if (form.background !== null) params["background"] = form.background;
  if (form.format !== null) params["output_format"] = form.format;
  if (form.count > 1) params["count"] = Math.min(form.count, maxImageCount(place.facts));
  const label = form.label.trim();
  if (label !== "") params["label"] = label;
  if (form.characters.length > 0) params["characters"] = [...form.characters];
  if (form.locations.length > 0) params["locations"] = [...form.locations];
  if (form.styles.length > 0) params["styles"] = [...form.styles];
  const inputs: { role: string; ref: string }[] = [];
  const images = maxReferenceImages(place.facts) > 0 ? form.images : [];
  for (const ref of images) inputs.push({ role: "images", ref });
  if (images.length > 0 && form.mask !== null) inputs.push({ role: "mask", ref: form.mask });
  return { params, inputs };
}

// ---------------------------------------------------------------------------------------------
// The project's entities and files

/**
 * @param items - a slice's items by id; undefined when the slice is absent.
 * @returns the entities by name; null when the slice is absent, and null too when there are none (nothing to pick).
 */
function namedOf(
  items: Readonly<Record<string, { id: string; name: string }>> | undefined,
): Named[] | null {
  if (items === undefined) return null;
  const list = Object.values(items)
    .map((item) => ({ id: item.id, name: item.name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return list.length === 0 ? null : list;
}

/**
 * @param state - the project state; null before the first read.
 * @returns what the lineage picks offer.
 */
export function lineageOf(state: WireState | null): LineageSources {
  const components = state?.components;
  return {
    characters: namedOf(components?.char?.items),
    locations: namedOf(components?.loc?.items),
    styles: namedOf(components?.style?.items),
  };
}

/**
 * @param state - the project state; null before the first read.
 * @param pngOnly - whether only PNG files are offered (a mask).
 * @returns the library's image files the user can pick, newest first; held ones are left out.
 */
export function imageItems(state: WireState | null, pngOnly: boolean): MediaPickerItem[] {
  const slice = state?.components.asset;
  if (state === null || slice === undefined) return [];
  const files = new Map(state.assets.map((file) => [String(file.id), file]));
  const entries = Object.values(slice.items)
    .filter((entry) => entry.review !== "held")
    .toSorted((a, b) => (a.added_at < b.added_at ? 1 : a.added_at > b.added_at ? -1 : 0));
  const items: MediaPickerItem[] = [];
  for (const entry of entries) {
    const file = files.get(String(entry.id));
    if (file === undefined || kindOfMime(file.mime) !== "image") continue;
    if (pngOnly && file.mime.toLowerCase() !== "image/png") continue;
    items.push({
      id: file.id,
      name: file.name,
      kind: "image",
      thumbUrl: file.thumb_url ?? file.url,
    });
  }
  return items;
}

/**
 * @param state - the project state; null before the first read.
 * @param id - an asset id.
 * @returns the file's name for a chip; the id's head when the state lists no such file.
 */
export function fileName(state: WireState | null, id: string): string {
  const file = state?.assets.find((entry) => String(entry.id) === id);
  return file?.name ?? id.slice(0, 8);
}
