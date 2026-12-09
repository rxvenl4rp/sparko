
const list = document.getElementById("bookwork-list");
const refreshButton = document.getElementById("refresh");

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

async function renderBookworks() {
  if (!list) {
    console.error("Maths AI: Could not find #bookwork-list");
    return;
  }

  try {
    const stored = await chrome.storage.local.get("bookworks");
    const bookworks = stored.bookworks || {};
    const groups = Object.entries(bookworks);

    console.log("Maths AI: Bookworks loaded:", bookworks);

    if (groups.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          No saved bookwork answers yet.
          <br><br>
          Complete a Sparx question and wait for
          the green Correct! result.
        </div>
      `;
      return;
    }

    groups.sort((a, b) =>
      (a[1].title || "").localeCompare(
        b[1].title || "",
        undefined,
        { numeric: true }
      )
    );

    list.innerHTML = groups.map(([key, group]) => {
      const answers = Object.entries(group.answers || {})
        .sort((a, b) =>
          a[0].localeCompare(
            b[0],
            undefined,
            { numeric: true }
          )
        );

      return `
        <section class="bookwork-card">
          <div class="bookwork-heading">
            ${escapeHtml(group.title || "Bookwork")}
          </div>

          ${
            answers.length
              ? answers.map(([question, entry]) => `
                  <div class="answer-row">
                    <span class="question-name">
                      ${escapeHtml(question)}
                    </span>
                    <span class="question-answer">
                      ${escapeHtml(entry.answer ?? "")}
                    </span>
                  </div>
                `).join("")
              : `<div class="empty-state">No answers in this bookwork yet.</div>`
          }
        </section>
      `;
    }).join("");

  } catch (error) {
    console.error("Maths AI: Failed to load bookworks:", error);

    list.innerHTML = `
      <div class="empty-state">
        Could not load saved answers. Check the console for errors.
      </div>
    `;
  }
}

if (refreshButton) {
  refreshButton.addEventListener("click", renderBookworks);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.bookworks) {
    renderBookworks();
  }
});

renderBookworks();
