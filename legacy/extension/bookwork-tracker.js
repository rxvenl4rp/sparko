
(() => {
  "use strict";

  let saveInProgress = false;
  let lastSavedSignature = "";

  function getCurrentQuestion() {
    const selected = document.querySelector(
      '[class*="TaskItemsContainer"] a[class*="_Selected_"]'
    );

    if (!selected) return null;

    const label = selected.querySelector("span")
      ?.textContent?.trim();

    const href = selected.getAttribute("href");

    if (!label || !href || label.toLowerCase() === "summary") {
      return null;
    }

    const match = href.match(
      /\/package\/([^/]+)\/task\/([^/]+)\/item\/([^/?#]+)/i
    );

    if (!match) return null;

    return {
      label,
      href,
      packageId: match[1],
      taskId: match[2],
      itemId: match[3]
    };
  }

  function getCorrectAnswer() {
    const result = document.querySelector(
      '[class*="ResultContainer"][class*="_Correct_"]'
    );

    if (!result) return null;

    const message = result.querySelector(
      '[class*="ResultMessage"]'
    );

    if (!message || !/\bcorrect\b/i.test(message.textContent || "")) {
      return null;
    }

    // Sparx changes data-ref values between questions,
    // so don't rely on a particular identifier.
    const input = document.querySelector(
      'input.SparxPlusTextField[disabled][readonly]'
    );

    const answer = input?.value?.trim();

    if (!answer) return null;

    return answer;
  }

  async function checkAndSave() {
    if (saveInProgress) return;

    const question = getCurrentQuestion();
    const answer = getCorrectAnswer();

    if (!question || !answer) return;

    const signature = [
      question.packageId,
      question.taskId,
      question.itemId,
      answer
    ].join("/");

    if (signature === lastSavedSignature) return;

    saveInProgress = true;

    try {
      const stored = await chrome.storage.local.get({
        bookworks: {}
      });

      // Confirm that the page still shows the same question.
      const currentQuestion = getCurrentQuestion();
      const currentAnswer = getCorrectAnswer();

      if (
        !currentQuestion ||
        !currentAnswer ||
        currentQuestion.packageId !== question.packageId ||
        currentQuestion.taskId !== question.taskId ||
        currentQuestion.itemId !== question.itemId ||
        currentAnswer !== answer
      ) {
        return;
      }

      const bookworks = stored.bookworks || {};
      const groupKey = `${question.packageId}:${question.taskId}`;

      if (!bookworks[groupKey]) {
        const number = question.label.match(/^\d+/)?.[0];

        bookworks[groupKey] = {
          packageId: question.packageId,
          taskId: question.taskId,
          title: number ? `Bookwork ${number}` : "Bookwork",
          answers: {}
        };
      }

      if (!bookworks[groupKey].answers) {
        bookworks[groupKey].answers = {};
      }

      bookworks[groupKey].answers[question.label] = {
        answer,
        href: question.href,
        itemId: question.itemId,
        savedAt: new Date().toISOString()
      };

      await chrome.storage.local.set({ bookworks });

      lastSavedSignature = signature;

      console.log(
        `Maths AI: Successfully saved ${question.label} = ${answer}`
      );

    } catch (error) {
      console.error("Maths AI bookwork save failed:", error);
    } finally {
      saveInProgress = false;
    }
  }

  function startTracker() {
    if (!document.documentElement) {
      requestAnimationFrame(startTracker);
      return;
    }

    const observer = new MutationObserver(checkAndSave);

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "value"]
    });

    setInterval(checkAndSave, 500);

    checkAndSave();

    console.log("Maths AI: Bookwork tracker is running.");
  }

  startTracker();
})();
