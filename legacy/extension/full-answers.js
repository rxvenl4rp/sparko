
const answerText = document.getElementById("answerText");
const answerMeta = document.getElementById("answerMeta");
const emptyMessage = document.getElementById("emptyMessage");
const copyButton = document.getElementById("copyAnswer");
const refreshButton = document.getElementById("refreshAnswer");
const copyMessage = document.getElementById("copyMessage");

let currentAnswer = "";

async function loadFullAnswer() {
  copyMessage.textContent = "";

  try {
    const result = await chrome.storage.local.get("latestFullAnswer");
    const saved = result.latestFullAnswer;

    if (!saved || !saved.text) {
      currentAnswer = "";
      answerText.textContent = "";
      answerMeta.textContent = "No saved answer";
      emptyMessage.hidden = false;
      copyButton.hidden = true;
      return;
    }

    currentAnswer = saved.text;

    answerText.textContent = saved.text;
    emptyMessage.hidden = true;
    copyButton.hidden = false;

    const date = saved.savedAt
      ? new Date(saved.savedAt).toLocaleString()
      : "Unknown time";

    answerMeta.textContent =
      "Saved: " + date +
      (saved.model ? "  |  Model: " + saved.model : "");

  } catch (error) {
    answerMeta.textContent = "Could not load the saved answer.";
    answerText.textContent = error.message || "";
  }
}

copyButton.addEventListener("click", async () => {
  if (!currentAnswer) return;

  try {
    await navigator.clipboard.writeText(currentAnswer);
    copyMessage.textContent = "Full answer copied!";
  } catch (error) {
    copyMessage.textContent =
      "Could not copy automatically. Please select and copy the text.";
  }
});

refreshButton.addEventListener("click", loadFullAnswer);

loadFullAnswer();
