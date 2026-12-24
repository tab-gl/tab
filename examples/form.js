import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

const $tab_name = $tab_state("");
const $tab_email = $tab_state("");
const $tab_message = $tab_state("");
function submit(event) {
event.preventDefault();
let contact = { name: $tab_name.get(), email: $tab_email.get() };
$tab_message.set(`Thanks, ${contact.name}! We'll reply to ${contact.email}.`);
}
$tab_mount(() => $tab_html`
  <main>
    <h1>Contact</h1>
    <form data-tab-event-0="">
      <label>Name <input value="${$tab_name.get()}" data-tab-event-1=""></label>
      <label>Email <input type="email" value="${$tab_email.get()}" data-tab-event-2=""></label>
      <button>Send</button>
    </form>
    <p>${$tab_message.get()}</p>
  </main>
`, [{ id: 0, event: "submit", handler: submit }, { id: 1, event: "input", handler: function(event) { $tab_name.set(event.target.value); } }, { id: 2, event: "input", handler: function(event) { $tab_email.set(event.target.value); } }]);
