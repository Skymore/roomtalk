import { expect, it } from 'vitest';
import i18n from './i18n';

it.each([
  ['en', 'Personal agent sections', 'Chat examples'],
  ['zh', '个人助理栏目', '对话示例'],
  ['hi', 'व्यक्तिगत सहायक अनुभाग', 'बातचीत के उदाहरण'],
  ['ja', 'エージェントのセクション', '会話の例'],
  ['ko', '개인 에이전트 메뉴', '대화 예시'],
])('keeps %s agent labels when merging fallback resources', (language, sections, examples) => {
  const t = i18n.getFixedT(language);
  expect(t('personalAgentSections')).toBe(sections);
  expect(t('personalChatExamples')).toBe(examples);
});
