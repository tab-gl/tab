import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

const $tab_seconds = $tab_state(0);
setInterval(function() {
$tab_seconds.set(($tab_seconds.get() + 1));
}, 1000);
$tab_mount(() => $tab_html`
  <main>
    <h1>Uptime</h1>
    <p>${$tab_seconds.get()} seconds</p>
  </main>
`, []);
