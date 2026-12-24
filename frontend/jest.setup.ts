import "@testing-library/jest-dom";

// window.location.origin is provided by jest-environment-jsdom and configured
// via testEnvironmentOptions.url in jest.config.js (jsdom 26 made the
// location object non-configurable, so we no longer redefine it here).

// jsdom 26 ships HTMLDialogElement (with a reflected `open` attribute and a
// UA rule hiding dialog:not([open])) but no showModal/show/close. These
// stand-ins toggle `open` and fire "close" like a browser does, so dialog
// content is visible to Testing Library queries. Top layer, inertness of the
// page behind and browser focusing steps are NOT emulated: Dialog moves focus
// itself, and trap behaviour is checked manually in a browser.
// Guarded because route tests run this file under the node environment.
if (typeof HTMLDialogElement !== "undefined") {
  const proto = HTMLDialogElement.prototype;
  if (typeof proto.showModal !== "function") {
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof proto.show !== "function") {
    proto.show = function show(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
  if (typeof proto.close !== "function") {
    proto.close = function close(this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) return;
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  }
}
