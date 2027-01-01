// A narrow window shows one thing at a time, the sessions or the chat; app.css says from which width on.
import { $ } from "./dom.js";

const columns = $(".chat-columns");
const show = (part) => {
  columns.dataset.narrow = part;
};

export const showChat = () => show("chat");
$("#show-chat").addEventListener("click", showChat);
$("#show-sessions").addEventListener("click", () => {
  show("sessions");
  $("#session-search").focus();
});
showChat();
