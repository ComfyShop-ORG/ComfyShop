const languageSelector = document.querySelector('.site-header nav');
const translatable = document.querySelectorAll('[data-language]');
const captions = Array.from(document.querySelector('video').textTracks);

function applyLanguage() {
  const language = location.hash === '#zh' ? 'zh' : 'en';
  document.documentElement.lang = language === 'zh' ? 'zh-Hans' : 'en';
  languageSelector.setAttribute('aria-label', language === 'zh' ? '语言' : 'Language');
  for (const section of translatable) {
    section.hidden = section.dataset.language !== language;
  }
  for (const link of languageSelector.querySelectorAll('a')) {
    link.setAttribute('aria-current', String(link.hash === '#' + language));
  }
  for (const track of captions) {
    track.mode = track.language === language ? 'showing' : 'disabled';
  }
}

window.addEventListener('hashchange', applyLanguage);
applyLanguage();
