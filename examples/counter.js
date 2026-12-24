import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

import { title } from "./labels.js";
const $tab_count = $tab_state(0);
function increment() {
$tab_count.set(($tab_count.get() + 1));
}
$tab_mount(() => $tab_html`
  <main>
    <h1>${title}</h1>
    <p>Count: ${$tab_count.get()}</p>
    <button data-tab-event-0="">Add one</button>
  </main>
`, [{ id: 0, event: "click", handler: increment }]);
