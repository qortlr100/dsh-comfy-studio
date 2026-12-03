/**
 * The screen strings of the preset plugin, in Korean: the built-in presets that the templates route adds (two note
 * presets and three drama recipes). Their names and bodies are what the user sees and edits; the text an agent reads
 * about presets (tool descriptions, results, the prompt section) is English and stays with the modules that write it.
 *
 * The recipes name agent tools in code. Each name must exist (`cs_char_add_references`, `cs_loc_add_references`,
 * `cs_asset_grab_still`, ...); the unit test of this module keeps them in step with the tool names in the code. They
 * hold no model file names, no provider names and no server details: where model specifics belong they point to the
 * workflow's family guide (`cs_workflow_model_family`).
 *
 * @module @cs/preset/strings
 */
import type { PresetKind, PresetRole } from "./types.ts";

/** One built-in preset. */
export interface PresetTemplate {
  name: string;
  description: string;
  content: string;
  /** Whether the whole text is always in the agent's context (the note presets) or read as a skill (the recipes). */
  inline: boolean;
  families?: string[];
  roles?: PresetRole[];
  kinds?: PresetKind[];
}

const CHARACTER_SHEET = `# 캐릭터 시트 레시피

캐릭터의 레퍼런스를 한 번에 맞춰 뽑을 때 쓰는 순서다. 목표는 클로즈업, 버스트, 전신, 시트, 의상, 표정이 같은 사람으로 보이는 것이다.

## 시작하기 전에

1. \`cs_char_get\`으로 프로필을 읽는다. 외모와 제한 사항(\`restrictions\`)을 먼저 지킨다.
2. \`cs_workflow_model_family\`로 모델 계열 안내를 읽고, 프롬프트 문체와 부정 프롬프트 여부는 그 안내를 따른다. 여기에 모델 이름을 적지 않는다.
3. \`cs_gen_targets\`와 \`cs_workflow_readiness\`로 실행 자리와 준비 상태를 확인한다. 막히면 멈추고 알린다.

## 뽑는 순서

1. 프롬프트 뼈대를 하나 정한다: 프로필의 프롬프트 태그를 그대로 붙이고, 바뀌는 부분(구도, 의상, 표정)만 끝에 둔다. 배경은 단색이나 단순한 것으로 쓴다.
2. 시드 필드 값을 \`values\`로 모든 시도에 같게 준다. 처음 마음에 든 시드를 \`cs_gen_get\`에서 읽어 이어서 쓴다.
3. 클로즈업, 버스트, 전신 순으로 뽑는다. 얼굴이 어긋나는 구도는 앞 구도의 채택본을 입력 이미지로 넣을 수 있는지 \`cs_workflow_get\`으로 확인한 뒤 쓴다.
4. 의상과 표정은 얼굴이 정해진 뒤에 뽑는다. 한 번에 \`count\`를 작게(1~2) 둔다.
5. \`cs_gen_run\`에 \`characters\`로 캐릭터를 꼭 넣는다. 그래야 계보가 이어진다.

생성은 설정에 따라 제안으로 남을 수 있다. 제안이면 무엇을 왜 뽑는지 한 줄로 설명하고, 사용자가 승인한 뒤 \`cs_proj_wait\`로 기다린다.

## 검토와 모으기

1. 결과는 검토 대기로 들어온다. \`cs_media_view\`로 얼굴, 손, 의상의 세부를 확인하고 본 것을 그대로 알린다. 채택은 사용자가 하고, 판정의 기록(\`cs_review_submit\`)은 만든 쪽이 아니라 검수하는 쪽이 한다.
2. 사용자가 채택한 이미지만 \`cs_char_add_references\`로 역할(\`cs_char_list\`의 역할)에 더한다. 짧은 메모로 구도와 시드를 적어 둔다. 검토 대기인 결과를 레퍼런스로 더하지 않는다.
3. 한 역할에 같은 구도를 여러 장 넣지 않는다. 더 나은 것이 나오면 사용자에게 바꿀지 묻는다.

## 프로필에 남길 것

- 반복해서 통한 태그와, 모델이 자꾸 틀리는 부분(예: 머리 모양이 바뀜)은 \`cs_char_update\`를 제안으로 올려 프로필의 금지 사항과 태그에 적는다. 사용자가 쓴 칸은 덮어쓰지 않는다.
- 한 장면의 우연한 결과를 프로필에 맞추지 않는다.

## 하지 않는다

- 레퍼런스를 지우거나 순서를 바꾸지 않는다. 사용자만 한다.
- 시트 한 장에 마음이 가는 대로 외모를 바꾸지 않는다.
`;

const LOCATION_SET = `# 장소·세트 일관성 레시피

같은 장소가 샷마다 다른 곳으로 보이지 않게 하는 순서다. 먼저 와이드 설정 샷으로 장소를 고정하고, 내부·디테일·시간대 변형은 그 뒤에 뽑는다.

## 시작하기 전에

1. \`cs_loc_get\`으로 장소 프로필을 읽는다. 공간, 시대·시간, 조명, 소품과 제한 사항(\`restrictions\`)이 기준이다. 없으면 \`cs_loc_list\`로 확인하고, 만들 때는 \`cs_loc_create\`를 제안으로 올린다.
2. 화풍이 있으면 \`cs_style_get\`도 읽는다. 장소의 태그와 화풍의 태그를 함께 쓴다.
3. 모델에 맞는 문체와 부정 프롬프트는 \`cs_workflow_model_family\`의 계열 안내를 따른다.

## 뽑는 순서

1. 와이드 설정 샷(\`wide\`)을 먼저 뽑는다. 사람이 없거나 작게 나오게 쓴다. 건물 모양, 방향, 큰 소품이 이 한 장에서 정해진다.
2. 마음에 드는 와이드 샷을 사용자가 채택하면 \`cs_loc_add_references\`로 \`wide\` 역할에 더한다. 채택 전의 결과는 더하지 않는다.
3. 내부(\`interior\`), 디테일(\`detail\`), 시간대 변형(\`time-variant\`)은 와이드 샷의 채택본을 참고 이미지 입력으로 넣을 수 있는 워크플로가 있으면 넣고(\`cs_workflow_get\`으로 입력을 확인), 없으면 고정 문구로만 맞춘다.
4. \`cs_gen_run\`에 \`locations\`로 장소를 넣는다. 화풍을 썼으면 \`styles\`도 넣는다.

## 고정 문구

- 장소의 프롬프트 태그는 바꾸지 않고 그대로 붙인다.
- 조명은 프로필의 \`lighting\`에서 한 줄로 뽑아 모든 샷에 같게 쓴다. 시간대 변형만 이 줄의 시간 단어를 바꾼다.
- 소품은 프로필의 \`props\`에 있는 것만 고정으로 적는다. 샷마다 새 소품을 더하면 장소가 달라 보인다.
- 날씨와 계절은 장면 지시에서 따로 쓰고 장소 문구와 섞지 않는다.

## 검토

\`cs_media_view\`로 와이드 샷과 새 샷을 번갈아 보며 구조(창, 문, 계단 위치)와 색조가 맞는지 확인한다. 어긋나면 어긋난 부분을 한 줄로 알리고 고정 문구를 보강해 다시 뽑는다. 같은 실패를 되풀이해 돌리지 않는다.

생성이 제안으로 남으면 무엇을 왜 뽑는지 한 줄로 설명하고 승인을 기다린다. 결과를 알릴 때는 에셋 ID와 확인한 점, 확인하지 못한 점을 나눠 적는다.

## 하지 않는다

- 레퍼런스를 지우거나 역할을 바꾸지 않는다. 사용자만 한다.
- 검토 대기인 결과를 장소의 레퍼런스로 더하지 않는다.
`;

const SHOT_CONTINUITY = `# 연속 샷(I2V) 연출 레시피

앞 샷의 끝 프레임에서 다음 샷을 이어 가며 이미지-투-비디오로 연속성을 지키는 순서다.

## 시작하기 전에

1. 샷 목록을 프로젝트 문서에서 읽고(\`cs-documents\` 절차), 이어 붙일 샷의 순서를 확인한다. 순서가 불확실하면 묻는다.
2. 이미지를 입력으로 받는 영상 워크플로가 있는지 \`cs_workflow_list\`와 \`cs_workflow_get\`으로 찾는다. 없으면 멈추고 알린다.
3. 모델 문체와 길이 한도는 \`cs_workflow_model_family\`의 안내를 따른다.

## 샷을 잇는 순서

1. 앞 샷의 영상이 끝난 뒤(\`cs_proj_wait\`) \`cs_asset_grab_still\`로 끝 프레임(\`at\`: \`last\`)을 뽑는다. 끝 프레임이 흐릿하면 마지막보다 조금 앞의 초를 지정한다.
2. 뽑은 스틸을 \`cs_media_view\`로 확인한다. 눈을 감았거나 번진 프레임이면 다른 초를 고른다.
3. 그 스틸을 다음 샷의 입력 이미지로 \`cs_gen_run\`의 \`inputs.media\`와 \`media_fields\`에 넣는다. 다음 샷의 프롬프트는 이미지에 이미 있는 것을 다시 묘사하지 않고 움직임만 쓴다.
4. 인물이 나오면 \`characters\`, 장소와 화풍이 있으면 \`locations\`와 \`styles\`를 넣는다.
5. 다시 뽑을 때는 \`retake_of\`를 쓴다.

## 연속성 문구

- 모션: 앞 샷이 끝난 방향과 속도를 이어 쓴다(예: 앞 샷에서 오른쪽으로 걷다 끝났다면 다음 샷 첫 문장도 오른쪽으로 걷는 것으로 시작한다).
- 카메라: 움직임 하나만 쓴다. 앞 샷의 카메라 움직임이 멈추며 끝났다면 새 움직임은 천천히 시작하게 쓴다.
- 조명: 프로필의 조명 문구를 앞 샷과 같게 쓴다. 시간이 지났다면 장면 지시에 이유를 적는다.

## 경계 확인

1. 두 샷의 영상을 \`cs_media_inspect\`로 확인한다. 이어지는 자리에 정지나 검은 구간이 없는지 본다.
2. 앞 샷의 마지막 프레임과 다음 샷의 첫 프레임을 \`cs_media_view\`로 \`times\`를 지정해 나란히 본다. 인물의 위치, 의상, 빛의 방향이 같아야 한다.
3. 어긋나면 어긋난 항목을 보고하고, 사용자가 정하면 다시 뽑는다.

생성이 제안으로 남으면 무엇을 왜 뽑는지 한 줄로 설명하고 승인을 기다린다. 채택과 지우기는 사용자가 한다. 결과를 알릴 때는 에셋 ID와 확인한 점, 확인하지 못한 점을 나눠 적는다.

## 하지 않는다

- 검토 대기 영상을 최종으로 말하지 않는다.
- 한 샷을 여러 번 되풀이해 돌리지 않는다. 원인을 말하고 묻는다.
`;

/**
 * The built-in presets, in the order they are created. The two notes are inline (always in the agent's context); the
 * recipes are read as skills when the work needs them. Every one is enabled and has auto-improve off (the user
 * switches it on per preset).
 */
export const PRESET_TEMPLATES: readonly PresetTemplate[] = [
  {
    name: "사용자 메모",
    description: "사용자가 기억해 달라고 한 것: 사용자 자신과 취향, 작업 방식",
    content: "# 사용자 메모\n\n사용자가 기억해 달라고 한 자신과 취향, 작업 방식을 여기에 적는다.\n",
    inline: true,
  },
  {
    name: "작업 메모",
    description: "작업하며 알게 된 것: 통한 해결책, 모델의 버릇",
    content: "# 작업 메모\n\n작업하며 알게 된 것(통한 해결책, 모델의 버릇)을 여기에 적는다.\n",
    inline: true,
  },
  {
    name: "캐릭터 시트 레시피",
    description:
      "캐릭터 레퍼런스(클로즈업, 버스트, 전신, 시트, 의상, 표정)를 같은 뼈대로 뽑아 채택본만 모으는 순서",
    content: CHARACTER_SHEET,
    inline: false,
    kinds: ["character"],
    roles: ["producer"],
  },
  {
    name: "장소·세트 일관성 레시피",
    description: "와이드 설정 샷을 먼저 고정하고 내부·디테일·시간대 변형을 잇는 순서와 고정 문구",
    content: LOCATION_SET,
    inline: false,
    kinds: ["location"],
    roles: ["producer"],
  },
  {
    name: "연속 샷(I2V) 연출 레시피",
    description: "앞 샷의 끝 프레임으로 다음 샷을 이어 뽑는 순서, 모션·조명 연속성 문구, 경계 확인",
    content: SHOT_CONTINUITY,
    inline: false,
    kinds: ["shot"],
    roles: ["planner", "producer"],
  },
];
