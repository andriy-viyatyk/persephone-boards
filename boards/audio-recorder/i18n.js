window.AudioRecorderI18n = Object.freeze({
  t(key, params) { return window.persephone.i18n.t(key, params); },
  /** Fills static texts: data-i18n (text), data-i18n-aria (aria-label), data-i18n-title (tooltip). */
  bind(root = document) {
    root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = this.t(el.dataset.i18n); });
    root.querySelectorAll("[data-i18n-aria]").forEach((el) => { el.setAttribute("aria-label", this.t(el.dataset.i18nAria)); });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => { el.title = this.t(el.dataset.i18nTitle); });
  }
});
