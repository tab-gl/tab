import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from "../runtime/runtime.js";

const $tab_todos = $tab_state([`Read the Tab guide`, `Build a tiny app`]);
const $tab_draft = $tab_state("");
function addTodo(event) {
event.preventDefault();
if (($tab_draft.get() !== "")) {
$tab_todos.set($tab_todos.get().concat([$tab_draft.get()]));
$tab_draft.set("");
}
}
$tab_mount(() => $tab_html`
  <main>
    <h1>Today</h1>
    <form data-tab-event-0="">
      <input value="${$tab_draft.get()}" placeholder="A thing to do" data-tab-event-1="">
      <button>Add task</button>
    </form>
    <ul>${$tab_each($tab_todos.get(), function(todo) {
return todo;
})}</ul>
  </main>
`, [{ id: 0, event: "submit", handler: addTodo }, { id: 1, event: "input", handler: function(event) { $tab_draft.set(event.target.value); } }]);
