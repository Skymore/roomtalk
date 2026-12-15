export function localSpeechVoices() {
  const voices = (window.speechSynthesis?.getVoices() ?? []).filter(v => v.localService && v.voiceURI);
  return {
    zh: voices.filter(v => /^zh([-_]|$)/i.test(v.lang)),
    en: voices.filter(v => /^en([-_]|$)/i.test(v.lang)),
  };
}

export function savedVoiceId(language: string) {
  try { return localStorage.getItem('roomtalk-voice-' + language) || ''; }
  catch { return ''; }
}

export function saveVoiceId(language: string, id: string) {
  try {
    const key = 'roomtalk-voice-' + language;
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

export function chatVoices() {
  const zh = savedVoiceId('zh');
  const en = savedVoiceId('en');
  if (!zh && !en) return {};
  const voices = localSpeechVoices();
  return {
    'zh-CN': voices.zh.find(v => v.voiceURI === zh),
    'en-US': voices.en.find(v => v.voiceURI === en),
  };
}
