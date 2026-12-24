import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

const $tab_url = $tab_state(`https://example.com`);
const $tab_result = $tab_state(`Enter a URL and load it.`);
const $tab_status = $tab_state(`Ready`);
function load(event) {
event.preventDefault();
$tab_status.set(`Loading...`);
fetch($tab_url.get()).then(function(response) {
if ((!response.ok)) {
return (`Request failed: ` + response.status);
}
return response.text();
}).then(function(text) {
$tab_result.set(text);
$tab_status.set(`Done`);
}).catch(function(error) {
$tab_result.set(error.message);
$tab_status.set(`Error`);
});
}
$tab_mount(() => $tab_html`
  <main>
    <h1>Fetch a URL</h1>
    <form data-tab-event-0="">
      <input value="${$tab_url.get()}" data-tab-event-1="">
      <button>Fetch</button>
    </form>
    <p>${$tab_status.get()}</p>
    <pre>${$tab_result.get()}</pre>
  </main>
`, [{ id: 0, event: "submit", handler: load }, { id: 1, event: "input", handler: function(event) { $tab_url.set(event.target.value); } }]);
