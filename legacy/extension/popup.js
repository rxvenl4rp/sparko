
const solveButton = document.getElementById("solve");
const message = document.getElementById("message");

solveButton.addEventListener("click", async () => {
  solveButton.disabled = true;
  solveButton.textContent = "Capturing and solving…";
  message.textContent = "";

  try {
    const result = await chrome.runtime.sendMessage({
      type: "SOLVE_ACTIVE_TAB"
    });

    if (!result?.success) {
      throw new Error(result?.error || "Could not start solving.");
    }

    window.close();
  } catch (error) {
    message.textContent = error.message || "Something went wrong.";
    solveButton.disabled = false;
    solveButton.innerHTML = "<span>✦</span> Solve question";
  }
});

document.getElementById("settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

document.getElementById("bookworks").addEventListener("click", () => {
  chrome.tabs.create({
    url: chrome.runtime.getURL("bookworks.html")
  });
});

document.getElementById("fullAnswers").addEventListener("click", () => {
  chrome.tabs.create({
    url: chrome.runtime.getURL("full-answers.html")
  });
});
