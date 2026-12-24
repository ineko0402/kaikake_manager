// The view has a sink for notifications. Only components can forward them.
class PassiveView {
  #bindings = new WeakMap();
  #notify;

  constructor(scope, notify) {
    this.scope = scope;
    this.#notify = notify;
  }

  find(id) {
    return this.scope.getElementById?.(id) ?? this.scope.querySelector('#' + CSS.escape(id));
  }

  all(selector) {
    return this.scope.querySelectorAll(selector);
  }

  create(tag) {
    return document.createElement(tag);
  }

  readForm(form) {
    return Object.fromEntries(new FormData(form));
  }

  confirm(message) {
    return window.confirm(message);
  }

  prompt(message, initial = '') {
    return window.prompt(message, initial);
  }

  copy(text) {
    return navigator.clipboard.writeText(text);
  }

  print() {
    window.print();
  }

  download(text, filename) {
    const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' }));
    const link = this.create('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  render(parameters) {
    for (const [id, { html, text, ...properties }] of Object.entries(parameters)) {
      const element = this.find(id);
      if (html !== undefined) element.innerHTML = html;
      if (text !== undefined) element.textContent = text;
      Object.assign(element, properties);
    }
  }

  observeHistory() {
    window.addEventListener('popstate', (event) => this.#notify('restorePage', event.state?.kaikake));
  }

  historyPage() {
    return window.history.state?.kaikake;
  }

  saveHistoryPage(page, replace = false) {
    const state = { kaikake: page };
    if (replace) window.history.replaceState(state, '');
    else window.history.pushState(state, '');
  }

  observeUnload() {
    window.addEventListener('beforeunload', (event) => {
      if (this.#notify('beforeUnload')) event.preventDefault();
    });
  }

  bind(element, type, action) {
    let bindings = this.#bindings.get(element);
    if (!bindings) this.#bindings.set(element, (bindings = new Map()));
    if (!bindings.has(type)) {
      element.addEventListener(type, (event) => {
        if (type === 'submit') event.preventDefault();
        const input = {
          type,
          target: event.target,
          currentTarget: element,
          shiftKey: event.shiftKey,
          key: event.key,
          isComposing: event.isComposing,
          preventDefault: () => event.preventDefault(),
        };
        for (const token of bindings.get(type)) this.#notify(token, input);
      });
      bindings.set(type, new Set());
    }
    bindings.get(type).add(action);
  }
}

export class Component {
  #actions = new WeakMap();
  #children = new Map();

  constructor(scope, parent = null, dispatch = null) {
    this.parent = parent;
    this.dispatch = dispatch;
    this.view = new PassiveView(scope, (type, detail) => this.emit(type, detail));
  }

  child(name, scope) {
    const existing = this.#children.get(name);
    if (existing) return existing;
    const child = new Component(scope, this);
    this.#children.set(name, child);
    return child;
  }

  on(element, type, key, handler) {
    // Dynamic rows share an action name but have independent input contexts.
    let actions = this.#actions.get(element);
    if (!actions) this.#actions.set(element, (actions = new Map()));
    actions.set(key, handler);
    this.view.bind(element, type, key);
  }

  emit(type, detail) {
    return this.route({ source: this, type, detail });
  }

  route(event) {
    if (this.parent) return this.parent.route(event);
    return this.dispatch(event);
  }

  handler(type, input) {
    return this.#actions.get(input?.currentTarget)?.get(type);
  }
}
