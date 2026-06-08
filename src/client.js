(() => {
  if (window.__DOC_RECORDER_CLIENT_INSTALLED__) {
    return;
  }

  window.__DOC_RECORDER_CLIENT_INSTALLED__ = true;

  const recorderConfig = window.__DOC_RECORDER_CONFIG;
  const endpoint = recorderConfig?.endpoint;
  const dedupeWindowMs = recorderConfig?.dedupeWindowMs ?? 120;
  const maxTextLength = 120;
  const eventCache = new Map();
  const noteShortcut = { altKey: true, shiftKey: true, code: "KeyN" };

  if (!endpoint) {
    console.warn("[doc-recorder] Missing endpoint configuration.");
    return;
  }

  function cssEscape(value) {
    if (window.CSS?.escape) {
      return window.CSS.escape(value);
    }

    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function isElement(value) {
    return value instanceof Element;
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, maxTextLength);
  }

  function uniqueValues(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  function firstElementFromPath(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const item of path) {
      if (isElement(item)) {
        return item;
      }
    }

    return isElement(event.target) ? event.target : null;
  }

  function buildSelector(element) {
    if (!element) {
      return "unknown";
    }

    const preferredAttributes = ["data-testid", "data-test", "id", "name", "aria-label", "placeholder", "title"];
    for (const attributeName of preferredAttributes) {
      const attributeValue = element.getAttribute(attributeName);
      if (!attributeValue) {
        continue;
      }

      if (attributeName === "id") {
        return `#${cssEscape(attributeValue)}`;
      }

      return `[${attributeName}="${String(attributeValue).replace(/"/g, '\\"')}"]`;
    }

    const segments = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE && segments.length < 6) {
      const tagName = current.tagName.toLowerCase();
      let segment = tagName;

      if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) {
          const index = siblings.indexOf(current) + 1;
          segment += `:nth-of-type(${index})`;
        }
      }

      segments.unshift(segment);

      if (current.id) {
        segments.unshift(`#${cssEscape(current.id)}`);
        break;
      }

      current = current.parentElement;
    }

    return segments.join(" > ");
  }

  function getAttributeLabel(element) {
    const attributeNames = ["aria-label", "title", "placeholder", "name", "data-testid", "data-test"];
    for (const attributeName of attributeNames) {
      const value = normalizeText(element.getAttribute(attributeName));
      if (value) {
        return value;
      }
    }

    return "";
  }

  function getAssociatedLabel(element) {
    if (!element) {
      return "";
    }

    if (typeof element.labels?.length === "number" && element.labels.length > 0) {
      const labelText = normalizeText(Array.from(element.labels).map((label) => label.innerText || label.textContent || "").join(" "));
      if (labelText) {
        return labelText;
      }
    }

    const parentLabel = element.closest("label");
    if (parentLabel) {
      const labelText = normalizeText(parentLabel.innerText || parentLabel.textContent || "");
      if (labelText) {
        return labelText;
      }
    }

    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const labelText = normalizeText(labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || "")
        .join(" "));
      if (labelText) {
        return labelText;
      }
    }

    return "";
  }

  function getElementText(element) {
    return normalizeText(element?.innerText || element?.textContent || element?.value || "");
  }

  function getNearbyLabel(element) {
    if (!element) {
      return "";
    }

    const container = element.closest("tr, td, th, section, article, form, fieldset, li, div") || element.parentElement;
    const preferredSelectors = ["label", "legend", "th", "dt", "strong", "b", "h1", "h2", "h3", "h4", "h5", "h6"];

    for (const selector of preferredSelectors) {
      const nearby = container?.querySelector(selector);
      const text = normalizeText(nearby?.innerText || nearby?.textContent || "");
      if (text && text !== getElementText(element)) {
        return text;
      }
    }

    const previousText = normalizeText(element.previousElementSibling?.innerText || element.previousElementSibling?.textContent || "");
    if (previousText) {
      return previousText;
    }

    return "";
  }

  function getLabel(element) {
    return uniqueValues([
      getAssociatedLabel(element),
      getAttributeLabel(element),
      getElementText(element)
    ])[0] || "";
  }

  function getRowContext(element) {
    const row = element?.closest("tr, [role='row'], li");
    if (!row) {
      return [];
    }

    const cells = row.matches("li")
      ? [row]
      : Array.from(row.querySelectorAll("td, th, [role='cell'], [role='gridcell']"));

    return uniqueValues(cells.map((cell) => getElementText(cell))).slice(0, 4);
  }

  function isButtonLike(element) {
    if (!element) {
      return false;
    }

    const tagName = element.tagName.toLowerCase();
    const role = (element.getAttribute("role") || "").toLowerCase();
    const inputType = (element.getAttribute("type") || "").toLowerCase();

    return tagName === "button"
      || (tagName === "input" && ["button", "submit", "reset"].includes(inputType))
      || role === "button";
  }

  function isLinkLike(element) {
    return element?.tagName?.toLowerCase() === "a";
  }

  function buildActionSummary(type, element, payload) {
    if (type === "note") {
      return payload.noteText || payload.text || "Manual note added.";
    }

    if (type === "input") {
      const target = payload.label || payload.nearbyLabel || payload.selector;
      const valueText = payload.value ? ` \"${payload.value}\"` : " the requested information";
      return `Enter${valueText} in ${target}.`;
    }

    if (payload.rowContext?.length) {
      return `Row is clicked for \"${payload.rowContext.join(" | ")}\".`;
    }

    const label = payload.label || payload.nearbyLabel || payload.text || payload.selector;
    if (isButtonLike(element)) {
      return `Button \"${label}\" is clicked.`;
    }

    if (isLinkLike(element)) {
      return `Link \"${label}\" is clicked.`;
    }

    return `${label} is clicked.`;
  }

  function buildPayload(type, element, event) {
    const textValue = getElementText(element);
    const inputValue = typeof element?.value === "string" ? normalizeText(element.value) : undefined;
    const payload = {
      id: crypto.randomUUID(),
      type,
      timestamp: Date.now(),
      selector: buildSelector(element),
      frameUrl: window.location.href,
      pageUrl: window.location.href,
      text: textValue || undefined,
      value: type === "input" ? inputValue : undefined,
      x: typeof event.clientX === "number" ? event.clientX : undefined,
      y: typeof event.clientY === "number" ? event.clientY : undefined,
      tagName: element?.tagName?.toLowerCase(),
      label: getLabel(element) || undefined,
      nearbyLabel: getNearbyLabel(element) || undefined,
      rowContext: getRowContext(element),
      noteText: undefined,
      actionSummary: undefined
    };

    payload.actionSummary = buildActionSummary(type, element, payload);
    if (!payload.rowContext.length) {
      delete payload.rowContext;
    }

    return payload;
  }

  function buildNotePayload(noteText) {
    const cleanedText = normalizeText(noteText);
    return {
      id: crypto.randomUUID(),
      type: "note",
      timestamp: Date.now(),
      selector: "manual-note",
      frameUrl: window.location.href,
      pageUrl: window.location.href,
      text: cleanedText,
      value: undefined,
      x: undefined,
      y: undefined,
      tagName: "note",
      label: "Manual note",
      nearbyLabel: undefined,
      rowContext: undefined,
      noteText: cleanedText,
      actionSummary: cleanedText
    };
  }

  function isDuplicate(payload) {
    const dedupeKey = [payload.type, payload.selector, payload.value ?? "", payload.x ?? "", payload.y ?? ""].join("|");
    const lastTimestamp = eventCache.get(dedupeKey) ?? 0;
    if (payload.timestamp - lastTimestamp < dedupeWindowMs) {
      return true;
    }

    eventCache.set(dedupeKey, payload.timestamp);
    return false;
  }

  async function dispatchPayload(payload) {
    if (isDuplicate(payload)) {
      return;
    }

    try {
      await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        mode: "cors",
        keepalive: true,
        body: JSON.stringify(payload)
      });
    } catch (error) {
      console.warn("[doc-recorder] Failed to send event", error);
    }
  }

  function handleClick(event) {
    const element = firstElementFromPath(event);
    if (!element) {
      return;
    }

    void dispatchPayload(buildPayload("click", element, event));
  }

  function handleInput(event) {
    const element = firstElementFromPath(event);
    if (!element) {
      return;
    }

    void dispatchPayload(buildPayload("input", element, event));
  }

  function handleNoteShortcut(event) {
    if (event.code !== noteShortcut.code || event.altKey !== noteShortcut.altKey || event.shiftKey !== noteShortcut.shiftKey) {
      return;
    }

    event.preventDefault();
    const noteText = window.prompt("Add a workflow note for this step:");
    if (!normalizeText(noteText)) {
      return;
    }

    void dispatchPayload(buildNotePayload(noteText));
  }

  document.addEventListener("click", handleClick, true);
  document.addEventListener("input", handleInput, true);
  document.addEventListener("keydown", handleNoteShortcut, true);
})();
