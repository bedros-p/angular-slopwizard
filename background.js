// Rule to REMOVE the Content Security Policy
const cspRule = {
  "id": 1,
  "priority": 2, // High priority to run before other rules
  "action": {
    "type": "modifyHeaders",
    "responseHeaders": [
      {
        "header": "content-security-policy",
        "operation": "remove"
      }
    ]
  },
  "condition": {
    // Apply to main document requests from google.com domains
    "urlFilter": "||google.com",
    "resourceTypes": ["main_frame"]
  }
};

// Rule to redirect the script, using the logic from before
const redirectRule = {
  "id": 2,
  "priority": 1,
  "action": {
    "type": "redirect",
    "redirect": {
      "regexSubstitution": "\\1/dg=0/im=1/dti=1/\\2"
    }
  },
  "condition": {
    "regexFilter": "^(https://www\.gstatic\.com/.*?/am=[^/]+)/.*?/(rs=[^/]+).*",
    "resourceTypes": ["script"]
  }
};

chrome.declarativeNetRequest.updateDynamicRules({
  removeRuleIds: [1, 2],
  addRules: [cspRule, redirectRule]
});

console.log("Declarative Net Request rules to remove CSP and redirect script have been added.");
