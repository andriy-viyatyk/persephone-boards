(() => {
  const t = (key, params) => persephone.i18n.t(key, params);
  const applyI18n = (root = document) => {
    root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
    root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    root.querySelectorAll("[data-i18n-label]").forEach((el) => { el.setAttribute("aria-label", t(el.dataset.i18nLabel)); });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      el.title = t(el.dataset.i18nTitle);
      if (!el.textContent.trim() && !el.dataset.i18n) el.setAttribute("aria-label", el.title);
    });
  };
  Object.assign(globalThis, { t, applyI18n });
})();
