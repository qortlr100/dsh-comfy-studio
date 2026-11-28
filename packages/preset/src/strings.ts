/**
 * The screen strings of the preset plugin, in Korean: the built-in note presets that the templates route adds. Their
 * names and bodies are what the user sees and edits; the text an agent reads about presets (tool descriptions,
 * results, the prompt section) is English and stays with the modules that write it.
 *
 * @module @cs/preset/strings
 */

/** One built-in note preset. */
export interface PresetTemplate {
  name: string;
  description: string;
  content: string;
}

/**
 * The built-in note presets, in the order they are created: each is inline (always in the agent's context) and has
 * auto-improve on, so the agent keeps them up to date with partial edits.
 */
export const PRESET_TEMPLATES: readonly PresetTemplate[] = [
  {
    name: "사용자 메모",
    description: "사용자가 기억해 달라고 한 것: 사용자 자신과 취향, 작업 방식",
    content: "# 사용자 메모\n\n사용자가 기억해 달라고 한 자신과 취향, 작업 방식을 여기에 적는다.\n",
  },
  {
    name: "작업 메모",
    description: "작업하며 알게 된 것: 통한 해결책, 모델의 버릇",
    content: "# 작업 메모\n\n작업하며 알게 된 것(통한 해결책, 모델의 버릇)을 여기에 적는다.\n",
  },
];
