
const GEMINI_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/models/";

const OVERLAY_ID = "__maths_ai_overlay";
const FULL_ANSWER_STORAGE_KEY = "latestFullAnswer";

const MAX_OUTPUT_TOKENS = 8192;
const MAX_CONTINUATIONS = 2;

// Listen for requests from the extension popup and floating popup.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "SOLVE_ACTIVE_TAB") {
    solveActiveTab()
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          success: false,
          error: friendlyError(error)
        });
      });

    return true;
  }

  if (message.type === "RETRY_MATHS_AI") {
    solveActiveTab(sender.tab?.id)
      .then(sendResponse)
      .catch((error) => {
        updateOverlay(sender.tab?.id, {
          error: friendlyError(error)
        }).catch(() => {});

        sendResponse({
          success: false,
          error: friendlyError(error)
        });
      });

    return true;
  }
});

// Keep the floating popup visually consistent when Chrome zoom changes.
chrome.tabs.onZoomChange.addListener(({ tabId, newZoomFactor }) => {
  chrome.scripting.executeScript({
    target: { tabId },
    func: (overlayId, zoomFactor) => {
      const root = document.getElementById(overlayId);

      if (root) {
        root.style.setProperty(
          "--maths-ai-zoom",
          String(1 / zoomFactor)
        );
      }
    },
    args: [OVERLAY_ID, newZoomFactor]
  }).catch(() => {});
});

// Send a request to Gemini.
async function requestGemini(model, apiKey, contents) {
  const response = await fetch(
    `${GEMINI_ENDPOINT}${model}:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: MAX_OUTPUT_TOKENS
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    const apiMessage =
      data?.error?.message ||
      "Gemini could not process the request.";

    throw new Error(apiMessage);
  }

  const candidate = data?.candidates?.[0];

  const text = candidate?.content?.parts
    ?.map((part) => part.text || "")
    .join("\n")
    .trim() || "";

  return {
    text,
    finishReason: candidate?.finishReason || "UNKNOWN"
  };
}

// Generate the answer and automatically continue if Gemini
// reaches its output token limit.
async function generateCompleteAnswer(model, apiKey, contents) {
  let completeText = "";
  let finishReason = "UNKNOWN";
  let continuationCount = 0;

  let result = await requestGemini(model, apiKey, contents);

  if (!result.text) {
    throw new Error(
      "Gemini returned an empty answer. Please try again."
    );
  }

  completeText = result.text;
  finishReason = result.finishReason;

  // Keep asking Gemini to continue if it hit the token limit.
  while (
    finishReason === "MAX_TOKENS" &&
    continuationCount < MAX_CONTINUATIONS
  ) {
    continuationCount++;

    await new Promise((resolve) => setTimeout(resolve, 500));

    contents.push({
      role: "model",
      parts: [
        {
          text: result.text
        }
      ]
    });

    contents.push({
      role: "user",
      parts: [
        {
          text:
            "Continue your previous answer exactly where it stopped. " +
            "Do not repeat anything already written. " +
            "Finish the remaining explanation and include the complete " +
            "working and final answer if they have not already been given. " +
            "Preserve the existing format."
        }
      ]
    });

    result = await requestGemini(model, apiKey, contents);

    if (!result.text) {
      break;
    }

    completeText += "\n" + result.text;
    finishReason = result.finishReason;
  }

  const incomplete = finishReason === "MAX_TOKENS";

  if (incomplete) {
    completeText +=
      "\n\n[Warning: Gemini reached its output limit. " +
      "The explanation may still be incomplete. Press Retry to try again.]";
  }

  return {
    text: completeText,
    finishReason,
    continuationCount,
    incomplete
  };
}

async function solveActiveTab(tabId = null) {
  let tab;

  if (tabId) {
    tab = await chrome.tabs.get(tabId);
  } else {
    const tabs = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });

    tab = tabs[0];
  }

  if (!tab || !tab.id || !tab.windowId) {
    throw new Error("Could not find the active tab.");
  }

  const settings = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel"
  ]);

  const apiKey = settings.geminiApiKey;
  const model = settings.geminiModel || "gemini-2.0-flash";

  if (!apiKey) {
    throw new Error(
      "Please add your Gemini API key in the extension settings."
    );
  }

  const zoomFactor = await chrome.tabs.getZoom(tab.id);

  await injectOverlay(
    tab.id,
    "Preparing screenshot...",
    zoomFactor
  );

  await setOverlayVisibility(tab.id, false);
  await new Promise((resolve) => setTimeout(resolve, 150));

  let screenshot;

  try {
    screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "jpeg",
      quality: 82
    });
  } finally {
    await setOverlayVisibility(tab.id, true).catch(() => {});
  }

  await updateOverlay(tab.id, {
    status: "Reading and solving the question..."
  });

  const base64Image = screenshot.split(",")[1];

  const prompt = `
You are an expert maths problem-solving assistant.

Carefully inspect the screenshot and identify the maths question.

Solve the question accurately. Show all important working steps.
Explain the method clearly enough for a student to understand.

Check your calculations before giving the final answer.

If there is no readable maths question, explain that clearly.

Format your response EXACTLY like this:

FINAL ANSWER:
Put the final answer here.

WORKING:
Put the full step-by-step working here.

Do not deliberately shorten the working.
Do not stop halfway through a sentence or calculation.
Keep the final answer concise, but make the working complete.
`;

  const contents = [
    {
      role: "user",
      parts: [
        {
          text: prompt
        },
        {
          inline_data: {
            mime_type: "image/jpeg",
            data: base64Image
          }
        }
      ]
    }
  ];

  const generated = await generateCompleteAnswer(
    model,
    apiKey,
    contents
  );

  const generatedText = generated.text;

  // Save the combined original response and all continuations.
  await chrome.storage.local.set({
    [FULL_ANSWER_STORAGE_KEY]: {
      text: generatedText,
      model: model,
      savedAt: Date.now(),
      finishReason: generated.finishReason,
      continuationCount: generated.continuationCount,
      incomplete: generated.incomplete
    }
  });

  await updateOverlay(tab.id, {
    answer: generatedText
  });

  return {
    success: true,
    answer: generatedText,
    incomplete: generated.incomplete,
    continuationCount: generated.continuationCount
  };
}

// Create the floating popup on the webpage.
async function injectOverlay(tabId, status, zoomFactor = 1) {
  await chrome.scripting.executeScript({
    target: { tabId },

    func: (initialStatus, initialZoom, overlayId) => {
      let root = document.getElementById(overlayId);

      if (!root) {
        root = document.createElement("div");
        root.id = overlayId;

        root.style.cssText = `
          all: initial;
          position: fixed;
          top: 16px;
          left: 16px;
          z-index: 2147483647;
          width: 340px;
          transform: scale(var(--maths-ai-zoom, 1));
          transform-origin: top left;
          font-family: Inter, system-ui, sans-serif;
          color: #f5f6fa;
        `;

        const shadow = root.attachShadow({ mode: "open" });

        shadow.innerHTML = `
          <style>
            * {
              box-sizing: border-box;
            }

            .card {
              width: 100%;
              max-height: min(620px, 75vh);
              display: flex;
              flex-direction: column;
              overflow: hidden;
              background: #0b0d12;
              color: #f5f6fa;
              border: 1px solid #272d3a;
              border-radius: 15px;
              box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
            }

            .header {
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 12px;
              padding: 12px 14px;
              background: linear-gradient(145deg, #191e29, #12151d);
              border-bottom: 1px solid #202531;
            }

            .heading {
              font-size: 13px;
              font-weight: 700;
              letter-spacing: 0.2px;
            }

            .header-buttons {
              display: flex;
              align-items: center;
              gap: 8px;
            }

            button {
              font-family: inherit;
              cursor: pointer;
              border: 0;
            }

            .retry {
              padding: 8px 11px;
              border-radius: 9px;
              background: #f3f4f8;
              color: #11141b;
              font-size: 11px;
              font-weight: 750;
            }

            .retry:hover {
              background: #dfe2ea;
            }

            .close {
              width: 25px;
              height: 25px;
              border-radius: 7px;
              background: transparent;
              color: #aeb4c5;
              font-size: 18px;
            }

            .close:hover {
              background: #272d3a;
              color: white;
            }

            .content {
              padding: 14px;
              overflow-y: auto;
              min-height: 55px;
              background: #0b0d12;
            }

            .status {
              color: #aeb4c5;
              font-size: 12px;
              line-height: 1.5;
            }

            .answer-main {
              color: #ffffff;
              font-size: 16px;
              font-weight: 700;
              line-height: 1.6;
              white-space: pre-wrap;
              overflow-wrap: anywhere;
              margin-bottom: 12px;
            }

            .working-title {
              color: #b9b2ff;
              font-size: 11px;
              font-weight: 700;
              text-transform: uppercase;
              letter-spacing: 0.6px;
              margin-bottom: 5px;
            }

            .answer-details {
              color: #c4c8d4;
              font-size: 11px;
              line-height: 1.7;
              white-space: pre-wrap;
              overflow-wrap: anywhere;
            }

            .error {
              color: #ff8585;
              font-size: 12px;
              line-height: 1.5;
              white-space: pre-wrap;
              overflow-wrap: anywhere;
            }

            .hidden {
              display: none !important;
            }

            @media (max-width: 380px) {
              .card {
                width: calc(100vw - 32px);
              }
            }
          </style>

          <div class="card">
            <div class="header">
              <div class="heading">Maths AI</div>

              <div class="header-buttons">
                <button class="retry" type="button">
                  Retry
                </button>

                <button
                  class="close"
                  type="button"
                  aria-label="Close"
                >×</button>
              </div>
            </div>

            <div class="content">
              <div class="status"></div>
              <div class="error hidden"></div>
              <div class="answer-main hidden"></div>
              <div class="working-title hidden">Working</div>
              <div class="answer-details hidden"></div>
            </div>
          </div>
        `;

        shadow.querySelector(".close").addEventListener("click", () => {
          root.remove();
        });

        shadow.querySelector(".retry").addEventListener("click", () => {
          chrome.runtime.sendMessage({
            type: "RETRY_MATHS_AI"
          });
        });

        document.documentElement.appendChild(root);
      }

      root.style.setProperty(
        "--maths-ai-zoom",
        String(1 / initialZoom)
      );

      const shadow = root.shadowRoot;

      shadow.querySelector(".status").textContent = initialStatus;
      shadow.querySelector(".status").classList.remove("hidden");

      shadow.querySelector(".error").classList.add("hidden");
      shadow.querySelector(".answer-main").classList.add("hidden");
      shadow.querySelector(".working-title").classList.add("hidden");
      shadow.querySelector(".answer-details").classList.add("hidden");

      root.style.visibility = "visible";
    },

    args: [status, zoomFactor, OVERLAY_ID]
  });
}

// Hide or show the floating popup.
async function setOverlayVisibility(tabId, visible) {
  await chrome.scripting.executeScript({
    target: { tabId },

    func: (overlayId, shouldShow) => {
      const root = document.getElementById(overlayId);

      if (root) {
        root.style.visibility = shouldShow
          ? "visible"
          : "hidden";
      }
    },

    args: [OVERLAY_ID, visible]
  });
}

// Update the floating popup with the answer.
async function updateOverlay(tabId, result) {
  if (!tabId) return;

  await chrome.scripting.executeScript({
    target: { tabId },

    func: (result, overlayId) => {
      const root = document.getElementById(overlayId);

      if (!root || !root.shadowRoot) return;

      const shadow = root.shadowRoot;

      const status = shadow.querySelector(".status");
      const error = shadow.querySelector(".error");
      const answerMain = shadow.querySelector(".answer-main");
      const workingTitle = shadow.querySelector(".working-title");
      const answerDetails = shadow.querySelector(".answer-details");

      function formatMath(value) {
        let text = value;

        text = text.replace(
          /\\(?:displaystyle|textstyle|left|right)\b/g,
          ""
        );

        text = text.replace(
          /\\sqrt\s*\{([^{}]*)\}/g,
          "√($1)"
        );

        text = text.replace(
          /\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,
          "$1⁄$2"
        );

        const superscripts = {
          "0": "⁰",
          "1": "¹",
          "2": "²",
          "3": "³",
          "4": "⁴",
          "5": "⁵",
          "6": "⁶",
          "7": "⁷",
          "8": "⁸",
          "9": "⁹",
          "+": "⁺",
          "-": "⁻"
        };

        text = text.replace(
          /\^\{([^{}]*)\}/g,
          (_, power) =>
            [...power].map(char => superscripts[char] || char).join("")
        );

        text = text.replace(
          /\^([0-9+-])/g,
          (_, power) => superscripts[power] || power
        );

        const replacements = {
          "\\tan": "tan",
          "\\sin": "sin",
          "\\cos": "cos",
          "\\cot": "cot",
          "\\sec": "sec",
          "\\csc": "csc",
          "\\circ": "°",
          "\\times": "×",
          "\\cdot": "·",
          "\\div": "÷",
          "\\pi": "π",
          "\\theta": "θ",
          "\\alpha": "α",
          "\\beta": "β",
          "\\pm": "±",
          "\\le": "≤",
          "\\leq": "≤",
          "\\ge": "≥",
          "\\geq": "≥",
          "\\neq": "≠",
          "\\approx": "≈",
          "\\infty": "∞",
          "\\therefore": "∴",
          "\\angle": "∠"
        };

        for (const [command, symbol] of Object.entries(replacements)) {
          text = text.split(command).join(symbol);
        }

        text = text.replace(
          /\\text\s*\{([^{}]*)\}/g,
          "$1"
        );

        text = text.replace(/\$/g, "");
        text = text.replace(/\\[()[\]]/g, "");
        text = text.replace(/[{}]/g, "");

        text = text.replace(/\*\*(.*?)\*\*/g, "$1");
        text = text.replace(/\*(.*?)\*/g, "$1");

        return text.trim();
      }

      if (result.error) {
        status.classList.add("hidden");
        answerMain.classList.add("hidden");
        workingTitle.classList.add("hidden");
        answerDetails.classList.add("hidden");

        error.textContent = result.error;
        error.classList.remove("hidden");
        return;
      }

      if (result.status) {
        status.textContent = result.status;
        status.classList.remove("hidden");

        error.classList.add("hidden");
        answerMain.classList.add("hidden");
        workingTitle.classList.add("hidden");
        answerDetails.classList.add("hidden");
        return;
      }

      if (result.answer) {
        const fullText = result.answer;

        const finalMarker = "FINAL ANSWER:";
        const workingMarker = "WORKING:";

        let finalAnswer = fullText;
        let working = "";

        const finalIndex = fullText.indexOf(finalMarker);
        const workingIndex = fullText.indexOf(workingMarker);

        if (finalIndex !== -1) {
          const start = finalIndex + finalMarker.length;

          if (workingIndex !== -1 && workingIndex > start) {
            finalAnswer = fullText.slice(start, workingIndex).trim();

            working = fullText
              .slice(workingIndex + workingMarker.length)
              .trim();
          } else {
            finalAnswer = fullText.slice(start).trim();
          }
        }

        finalAnswer = formatMath(finalAnswer);
        working = formatMath(working);

        status.classList.add("hidden");
        error.classList.add("hidden");

        answerMain.textContent = finalAnswer || formatMath(fullText);
        answerMain.classList.remove("hidden");

        if (working) {
          workingTitle.classList.remove("hidden");

          answerDetails.textContent = working;
          answerDetails.classList.remove("hidden");
        } else {
          workingTitle.classList.add("hidden");
          answerDetails.classList.add("hidden");
        }
      }
    },

    args: [result, OVERLAY_ID]
  });
}

// Convert technical errors into readable messages.
function friendlyError(error) {
  const message = error?.message || String(error);

  if (
    message.includes("API_KEY_INVALID") ||
    message.toLowerCase().includes("api key not valid")
  ) {
    return "Your Gemini API key is invalid. Please check it in the extension settings.";
  }

  if (
    message.includes("429") ||
    message.toLowerCase().includes("quota")
  ) {
    return "Gemini's request limit has been reached. Please wait a little and try again.";
  }

  if (message.toLowerCase().includes("failed to fetch")) {
    return "Could not connect to Gemini. Check your internet connection and try again.";
  }

  return message;
}
