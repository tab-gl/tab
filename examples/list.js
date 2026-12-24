import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

const $tab_items = $tab_state([`Arc`, `Pulse`, `Signal`]);
const $tab_draft = $tab_state("");
function compact(value) {
let result = value;
while ((result.indexOf(` `) >= 0)) {
(result = result.replace(` `, ""));
}
return result;
}
function add(event) {
event.preventDefault();
if ((compact($tab_draft.get()) !== "")) {
$tab_items.set($tab_items.get().concat([compact($tab_draft.get())]));
$tab_draft.set("");
}
}
$tab_mount(() => $tab_html`
  <main>
    <h1>Quick list</h1>
    <form data-tab-event-0="">
      <input value="${$tab_draft.get()}" placeholder="New item" data-tab-event-1="">
      <button>Add</button>
    </form>
    <ul>${$tab_each($tab_items.get(), function(item) {
return item;
})}</ul>
  </main>
`, [{ id: 0, event: "submit", handler: add }, { id: 1, event: "input", handler: function(event) { $tab_draft.set(event.target.value); } }]);
