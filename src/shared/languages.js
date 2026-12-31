/* Page Switcher — shared languages, defaults and tiny offline dictionary.
 * Loaded as a classic script in popup, options, content scripts, and via importScripts in the service worker.
 */
(function (root) {
  'use strict';

  const LANGUAGES = [
    { code: 'en', name: 'English', native: 'English' },
    { code: 'fr', name: 'French', native: 'Français' },
    { code: 'es', name: 'Spanish', native: 'Español' },
    { code: 'de', name: 'German', native: 'Deutsch' },
    { code: 'it', name: 'Italian', native: 'Italiano' },
    { code: 'pt', name: 'Portuguese', native: 'Português' },
    { code: 'nl', name: 'Dutch', native: 'Nederlands' },
    { code: 'ru', name: 'Russian', native: 'Русский' },
    { code: 'ja', name: 'Japanese', native: '日本語' },
    { code: 'ko', name: 'Korean', native: '한국어' },
    { code: 'zh-CN', name: 'Chinese (Simplified)', native: '简体中文' },
    { code: 'zh-TW', name: 'Chinese (Traditional)', native: '繁體中文' },
    { code: 'ar', name: 'Arabic', native: 'العربية', rtl: true },
    { code: 'hi', name: 'Hindi', native: 'हिन्दी' },
    { code: 'tr', name: 'Turkish', native: 'Türkçe' },
    { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt' },
    { code: 'th', name: 'Thai', native: 'ไทย' },
    { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia' },
    { code: 'pl', name: 'Polish', native: 'Polski' },
    { code: 'uk', name: 'Ukrainian', native: 'Українська' },
    { code: 'sv', name: 'Swedish', native: 'Svenska' },
    { code: 'da', name: 'Danish', native: 'Dansk' },
    { code: 'no', name: 'Norwegian', native: 'Norsk' },
    { code: 'fi', name: 'Finnish', native: 'Suomi' },
    { code: 'cs', name: 'Czech', native: 'Čeština' },
    { code: 'el', name: 'Greek', native: 'Ελληνικά' },
    { code: 'he', name: 'Hebrew', native: 'עברית', rtl: true },
    { code: 'ro', name: 'Romanian', native: 'Română' },
    { code: 'hu', name: 'Hungarian', native: 'Magyar' },
    { code: 'sk', name: 'Slovak', native: 'Slovenčina' },
    { code: 'bg', name: 'Bulgarian', native: 'Български' },
    { code: 'hr', name: 'Croatian', native: 'Hrvatski' },
    { code: 'sr', name: 'Serbian', native: 'Српски' },
    { code: 'sl', name: 'Slovenian', native: 'Slovenščina' },
    { code: 'lt', name: 'Lithuanian', native: 'Lietuvių' },
    { code: 'lv', name: 'Latvian', native: 'Latviešu' },
    { code: 'et', name: 'Estonian', native: 'Eesti' },
    { code: 'ms', name: 'Malay', native: 'Bahasa Melayu' },
    { code: 'fa', name: 'Persian', native: 'فارسی', rtl: true },
    { code: 'bn', name: 'Bengali', native: 'বাংলা' },
    { code: 'ta', name: 'Tamil', native: 'தமிழ்' },
    { code: 'ur', name: 'Urdu', native: 'اردو', rtl: true },
    { code: 'sw', name: 'Swahili', native: 'Kiswahili' },
    { code: 'ca', name: 'Catalan', native: 'Català' },
    { code: 'is', name: 'Icelandic', native: 'Íslenska' },
    { code: 'af', name: 'Afrikaans', native: 'Afrikaans' },
    { code: 'sq', name: 'Albanian', native: 'Shqip' },
    { code: 'ka', name: 'Georgian', native: 'ქართული' },
    { code: 'hy', name: 'Armenian', native: 'Հայերեն' },
    { code: 'az', name: 'Azerbaijani', native: 'Azərbaycan' },
    { code: 'mk', name: 'Macedonian', native: 'Македонски' },
    { code: 'eu', name: 'Basque', native: 'Euskara' },
    { code: 'gl', name: 'Galician', native: 'Galego' },
    { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી' },
    { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ' },
    { code: 'ml', name: 'Malayalam', native: 'മലയാളം' },
    { code: 'mr', name: 'Marathi', native: 'मराठी' },
    { code: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
    { code: 'ne', name: 'Nepali', native: 'नेपाली' },
    { code: 'si', name: 'Sinhala', native: 'සිංහල' },
    { code: 'km', name: 'Khmer', native: 'ខ្មែរ' },
    { code: 'my', name: 'Burmese', native: 'မြန်မာ' },
    { code: 'am', name: 'Amharic', native: 'አማርኛ' },
    { code: 'mn', name: 'Mongolian', native: 'Монгол' },
    { code: 'tl', name: 'Filipino', native: 'Tagalog' }
  ];

  const LANG_MAP = Object.create(null);
  for (const l of LANGUAGES) LANG_MAP[l.code] = l;

  const IS_FIREFOX = typeof navigator !== 'undefined' && /Firefox|FxiOS/i.test(navigator.userAgent || '');

  function defaultTargetLang() {
    const nav = (root.navigator && root.navigator.language) || 'en';
    const short = nav.split('-')[0].toLowerCase();
    if (short === 'en') return 'fr';
    return LANG_MAP[short] ? short : 'en';
  }

  const DEFAULTS = {
    targetLang: defaultTargetLang(),
    sourceLang: 'auto',
    selectionMode: 'auto', // 'auto' | 'icon' | 'hotkey'
    hoverKey: IS_FIREFOX ? 'ctrl' : 'alt', // 'alt' | 'ctrl' | 'shift' | 'off'
    showFloatingBar: true,
    ballPosition: null, // { rx, ry } normalized viewport position; null = bottom-right
    excludedSites: [],
    theme: 'auto'
  };

  /* Cross-browser WebExtension API bridge.
   * Chrome MV3 uses callbacks for some APIs; Firefox MV3 exposes Promise versions.
   * This helper lets the same source work in Chrome, Edge and Firefox unchanged.
   */
  function callApi(fn, ...args) {
    return new Promise((resolve, reject) => {
      if (typeof fn !== 'function') return reject(new Error('WebExtension API unavailable'));
      let settled = false;
      const lastError = () => (root.chrome && root.chrome.runtime && root.chrome.runtime.lastError) || null;
      const ok = (res) => {
        if (settled) return;
        settled = true;
        const err = lastError();
        if (err) reject(new Error(err.message || String(err)));
        else resolve(res);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        const le = lastError();
        reject(new Error((le && le.message) || (err && err.message) || String(err || 'API error')));
      };
      try {
        const ret = fn(...args, ok);
        if (ret && typeof ret.then === 'function') ret.then(ok, fail);
      } catch (e) {
        fail(e);
      }
    });
  }

  function getCommandShortcuts() {
    if (!root.chrome || !root.chrome.commands || typeof root.chrome.commands.getAll !== 'function') {
      return Promise.resolve({});
    }
    return callApi(root.chrome.commands.getAll).then((list) => {
      const map = {};
      (list || []).forEach((c) => { if (c && c.name) map[c.name] = c.shortcut || ''; });
      return map;
    }).catch(() => ({}));
  }

  // Very common web UI strings for an instant offline first paint on navigation bars / buttons.
  // Keyed by target language -> { lowercase English source: translation }.
  const QUICK_DICT = {
    fr: { 'home': 'Accueil', 'search': 'Rechercher', 'menu': 'Menu', 'settings': 'Paramètres', 'sign in': 'Se connecter', 'log in': 'Connexion', 'sign up': "S'inscrire", 'log out': 'Déconnexion', 'next': 'Suivant', 'previous': 'Précédent', 'back': 'Retour', 'cancel': 'Annuler', 'save': 'Enregistrer', 'close': 'Fermer', 'more': 'Plus', 'share': 'Partager', 'download': 'Télécharger', 'loading': 'Chargement…', 'yes': 'Oui', 'no': 'Non', 'ok': 'OK', 'contact': 'Contact', 'about': 'À propos', 'help': 'Aide', 'privacy': 'Confidentialité', 'terms': 'Conditions', 'language': 'Langue', 'all rights reserved': 'Tous droits réservés', 'read more': 'Lire la suite', 'submit': 'Envoyer', 'login': 'Connexion', 'cart': 'Panier', 'add to cart': 'Ajouter au panier' },
    es: { 'home': 'Inicio', 'search': 'Buscar', 'menu': 'Menú', 'settings': 'Configuración', 'sign in': 'Iniciar sesión', 'log in': 'Iniciar sesión', 'sign up': 'Registrarse', 'log out': 'Cerrar sesión', 'next': 'Siguiente', 'previous': 'Anterior', 'back': 'Volver', 'cancel': 'Cancelar', 'save': 'Guardar', 'close': 'Cerrar', 'more': 'Más', 'share': 'Compartir', 'download': 'Descargar', 'loading': 'Cargando…', 'yes': 'Sí', 'no': 'No', 'ok': 'OK', 'contact': 'Contacto', 'about': 'Acerca de', 'help': 'Ayuda', 'privacy': 'Privacidad', 'terms': 'Términos', 'language': 'Idioma', 'all rights reserved': 'Todos los derechos reservados', 'read more': 'Leer más', 'submit': 'Enviar', 'cart': 'Carrito' },
    de: { 'home': 'Startseite', 'search': 'Suchen', 'menu': 'Menü', 'settings': 'Einstellungen', 'sign in': 'Anmelden', 'log in': 'Anmelden', 'sign up': 'Registrieren', 'log out': 'Abmelden', 'next': 'Weiter', 'previous': 'Zurück', 'back': 'Zurück', 'cancel': 'Abbrechen', 'save': 'Speichern', 'close': 'Schließen', 'more': 'Mehr', 'share': 'Teilen', 'download': 'Herunterladen', 'loading': 'Wird geladen…', 'yes': 'Ja', 'no': 'Nein', 'ok': 'OK', 'contact': 'Kontakt', 'about': 'Über uns', 'help': 'Hilfe', 'privacy': 'Datenschutz', 'terms': 'Bedingungen', 'language': 'Sprache', 'all rights reserved': 'Alle Rechte vorbehalten', 'read more': 'Mehr erfahren' },
    it: { 'home': 'Home', 'search': 'Cerca', 'menu': 'Menu', 'settings': 'Impostazioni', 'sign in': 'Accedi', 'sign up': 'Registrati', 'log out': 'Esci', 'next': 'Avanti', 'previous': 'Indietro', 'back': 'Indietro', 'cancel': 'Annulla', 'save': 'Salva', 'close': 'Chiudi', 'more': 'Altro', 'share': 'Condividi', 'download': 'Scarica', 'yes': 'Sì', 'no': 'No', 'contact': 'Contatti', 'about': 'Chi siamo' },
    pt: { 'home': 'Início', 'search': 'Pesquisar', 'menu': 'Menu', 'settings': 'Configurações', 'sign in': 'Entrar', 'sign up': 'Cadastrar-se', 'log out': 'Sair', 'next': 'Próximo', 'previous': 'Anterior', 'back': 'Voltar', 'cancel': 'Cancelar', 'save': 'Salvar', 'close': 'Fechar', 'more': 'Mais', 'share': 'Compartilhar', 'download': 'Baixar', 'yes': 'Sim', 'no': 'Não', 'contact': 'Contato' },
    ar: { 'home': 'الرئيسية', 'search': 'بحث', 'menu': 'القائمة', 'settings': 'الإعدادات', 'sign in': 'تسجيل الدخول', 'sign up': 'إنشاء حساب', 'next': 'التالي', 'previous': 'السابق', 'cancel': 'إلغاء', 'save': 'حفظ', 'close': 'إغلاق', 'more': 'المزيد', 'share': 'مشاركة', 'download': 'تنزيل' },
    ja: { 'home': 'ホーム', 'search': '検索', 'menu': 'メニュー', 'settings': '設定', 'sign in': 'ログイン', 'sign up': '新規登録', 'next': '次へ', 'previous': '前へ', 'back': '戻る', 'cancel': 'キャンセル', 'save': '保存', 'close': '閉じる', 'more': 'もっと見る', 'share': '共有', 'download': 'ダウンロード' },
    'zh-CN': { 'home': '首页', 'search': '搜索', 'menu': '菜单', 'settings': '设置', 'sign in': '登录', 'sign up': '注册', 'next': '下一页', 'previous': '上一页', 'back': '返回', 'cancel': '取消', 'save': '保存', 'close': '关闭', 'more': '更多', 'share': '分享', 'download': '下载' },
    ru: { 'home': 'Главная', 'search': 'Поиск', 'menu': 'Меню', 'settings': 'Настройки', 'sign in': 'Войти', 'sign up': 'Регистрация', 'next': 'Далее', 'previous': 'Назад', 'back': 'Назад', 'cancel': 'Отмена', 'save': 'Сохранить', 'close': 'Закрыть', 'more': 'Ещё', 'share': 'Поделиться' }
  };

  function lookupQuickDict(text, targetLang, sourceLang) {
    // Only for exact short English UI strings when source is auto or en.
    if (sourceLang !== 'auto' && sourceLang !== 'en') return null;
    if (!text || text.length > 32) return null;
    const dict = QUICK_DICT[targetLang];
    if (!dict) return null;
    const hit = dict[text.toLowerCase().trim()];
    if (!hit) return null;
    // Preserve trailing ellipsis/punctuation spacing lightly.
    return hit;
  }

  function baseLang(code) {
    if (!code) return '';
    return String(code).toLowerCase().split('-')[0];
  }

  function langLabel(code) {
    if (code === 'auto') return 'Auto-detect';
    return (LANG_MAP[code] && LANG_MAP[code].name) || code;
  }

  root.PS_SHARED = {
    LANGUAGES,
    LANG_MAP,
    DEFAULTS,
    IS_FIREFOX,
    callApi,
    getCommandShortcuts,
    lookupQuickDict,
    baseLang,
    langLabel
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
