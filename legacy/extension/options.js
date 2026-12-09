const keyInput = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const saved = document.getElementById("saved");

chrome.storage.local.get(["geminiApiKey", "geminiModel"], data => {
  keyInput.value = data.geminiApiKey || "";
  modelInput.value = data.geminiModel || "gemini-2.5-flash";
});

document.getElementById("save").addEventListener("click", async () => {
  const apiKey = keyInput.value.trim();
  const model = modelInput.value.trim() || "gemini-2.5-flash";
  if (!apiKey) {
    saved.textContent = "Enter an API key first.";
    return;
  }
  await chrome.storage.local.set({ geminiApiKey: apiKey, geminiModel: model });
  saved.textContent = "Saved.";
  setTimeout(() => saved.textContent = "", 2200);
});