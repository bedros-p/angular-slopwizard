var globalCallee = ""
var appName = ""
let isForceRenderMode = false;
let sourceComponent = null;

function swapComponents(destinationVar, sourceVar) {
  const script = `
    (function() {
      const appName = "${appName}";
      const destExpr = "${destinationVar}".replace('_', appName);
      
      let sourceValue;
      if ("${sourceVar}".startsWith('_.')) {
        const sourceExpr = "${sourceVar}".replace('_', appName);
        try {
          sourceValue = eval(sourceExpr);
        } catch (e) {
          console.error("LaunchControl: Could not evaluate source expression:", sourceExpr, e);
          return;
        }
      } else {
        if (window.varToComponentMap && window.varToComponentMap["${sourceVar}"]) {
          sourceValue = window.varToComponentMap["${sourceVar}"];
        } else {
          console.error("LaunchControl: Source component '${sourceVar}' not found in varToComponentMap.");
          return;
        }
      }
      
      console.log("LaunchControl: Performing swap. Destination:", destExpr, "Source value:", sourceValue);
      
      try {
        const parts = destExpr.split('.');
        const prop = parts.pop();
        const objExpr = parts.join('.');
        let obj;
        try {
          obj = eval(objExpr);
        } catch (e) {
          console.error("LaunchControl: Could not evaluate destination object expression:", objExpr, e);
          return;
        }
        
        if (obj) {
          obj[prop] = sourceValue;
          console.log("LaunchControl: Swap complete.");
        } else {
          console.error("LaunchControl: Destination object not found:", objExpr);
        }
        
      } catch (e) {
        console.error("LaunchControl: Error during swap assignment:", e);
      }
    })();
  `;
  
  chrome.devtools.inspectedWindow.eval(script, (result, isException) => {
    if (isException) {
      console.error("LaunchControl: Failed to execute swap script:", isException);
    } else {
      console.log("LaunchControl: Swap script executed.");
    }
  });
}

function traverse(node, callback, parent = null) {
  if (!node) return;
  callback(node, parent);
  for (const key in node) {
    if (node.hasOwnProperty(key)) {
      const child = node[key];
      if (typeof child === 'object' && child !== null) {
        if (Array.isArray(child)) {
          child.forEach(c => traverse(c, callback, node));
        } else {
          traverse(child, callback, node);
        }
      }
    }
  }
}

function isEmptyRouterComponent(node) {
  if (node.type === 'AssignmentExpression' && node.right.type === 'CallExpression') {
    const callExpression = node.right;
    if (callExpression.callee.type === 'MemberExpression' && callExpression.arguments.length > 0) {
      const firstArg = callExpression.arguments[0];
      if (firstArg.type === 'ObjectExpression') {
        const properties = firstArg.properties;
        for (const prop of properties) {
          if (prop.value.type === 'ArrayExpression') {
            const elements = prop.value.elements;
            if (elements.length === 1 && elements[0].type === 'Literal' && elements[0].value === 'emptyRouterOutlet') {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

function getComponentInfo(node) {
  const info = {};
  const callExpression = node.right;

  if (callExpression.callee.type === 'MemberExpression') {
    info.callee = `${callExpression.callee.object.name}.${callExpression.callee.property.name}`;
  }

  const firstArg = callExpression.arguments[0];
  const properties = firstArg.properties;
  const dependenciesProperty = properties.find(p => p.key.name === 'dependencies');

  if (dependenciesProperty && dependenciesProperty.value.type === 'ArrayExpression') {
    info.dependencies = dependenciesProperty.value.elements.map(element => {
      if (element.type === 'MemberExpression') {
        return `${element.object.name}.${element.property.name}`;
      }
      return element.name;
    });
  }

  return info;
}

async function loadAndProcessModules(bootstrapResource) {
  const moduleToContentMap = new Map();

  if (!bootstrapResource) {
    console.log("No /m=_b resource found. Can't proceed with module loading.");
    return moduleToContentMap;
  }

  const url = new URL(bootstrapResource.url);
  const pathSegments = url.pathname.split('/').filter(s => s);

  const preservedSegmentPrefixes = ['k=', 'am=', 'rs='];
  const baseSegments = pathSegments.filter(segment => {
    if (segment.includes('=')) {
      return preservedSegmentPrefixes.some(p => segment.startsWith(p));
    }
    return true;
  });

  const moduleManagerSegments = [...baseSegments];
  const amIndex = moduleManagerSegments.findIndex(s => s.startsWith('am='));
  if (amIndex !== -1) {
    moduleManagerSegments.splice(amIndex + 1, 0, 'dg=0/im=1/dti=1');
  }

  url.pathname = '/' + moduleManagerSegments.join('/');
  const moduleManagerUrl = url.toString();

  console.log("Constructed Module Manager URL:", moduleManagerUrl);

  try {
    const scriptContent = await new Promise((resolve, reject) => {
      chrome.devtools.inspectedWindow.eval(`fetch('${moduleManagerUrl}').then(response => response.text()).then(text => { window.__launchcontrol_temp = text; })`, { promise: true }, (result, isException) => {
        if (isException) {
          reject(isException);
        } else {
          chrome.devtools.inspectedWindow.eval(`window.__launchcontrol_temp`, (content, isException) => {
            if (isException || !content) {
              reject(isException || "Empty content");
            } else {
              resolve(content);
            }
          });
        }
      });
    });

    // Parse scriptContent to extract module codes (those are in the code due to im=1, insert_markers)
    const moduleRegex = /\/\*_M:([a-zA-Z0-9_]+)\*\/([\s\S]*?)(?=\/\*\_M:[a-zA-Z0-9_]+\*\/|$)/g;
    let match;
    while ((match = moduleRegex.exec(scriptContent)) !== null) {
      const moduleName = match[1];
      const moduleCode = match[2].trim();
      moduleToContentMap.set(moduleName, moduleCode);
    }
    // console.log("Populated moduleToContentMap:", moduleToContentMap);

  } catch (e) {
    console.error("Error fetching or parsing module manager script:", e);
  }
  return moduleToContentMap;
}

async function processJavaScriptResources(resources, acorn, moduleToContentMap) {
  const initialJsFiles = resources.filter(file => file.type === 'script' && !file.url.startsWith('chrome-extension://'));
  const allFilesToProcess = [...initialJsFiles];

  // Add modules from moduleToContentMap to allFilesToProcess
  for (const [moduleName, moduleContent] of moduleToContentMap.entries()) {
    allFilesToProcess.push({ url: `module://${moduleName}`, content: moduleContent });
  }

  const fileContents = [];
  const callees = new Set();
  let filesProcessed = 0;

  await Promise.all(allFilesToProcess.map(file => {
    return new Promise(resolve => {
      // If the file already has content (from moduleToContentMap or initialJsFiles with content),
      // use it directly.
      if (file.content != undefined) {
        // Remove 'use strict' directives that can cause Acorn to throw errors
        const cleanedContent = file.content.replace(/['|"]use strict['|"];/g, '');

        // Log the first 10 lines of the cleaned content for debugging
        const lines = cleanedContent.split('\n');
        console.log(`Content of ${file.url} before parsing (length: ${cleanedContent.length}, first 10 lines):\n${lines.slice(0, 10).join('\n')}`);

        fileContents.push({ url: file.url, content: cleanedContent });
        try {
          const ast = acorn.parse(cleanedContent, { ecmaVersion: 2022 });
          traverse(ast, (node) => {
            if (isEmptyRouterComponent(node)) {
              const componentInfo = getComponentInfo(node);
              if (componentInfo.callee) {
                callees.add(componentInfo.callee);
                globalCallee = componentInfo.callee;

                // Inject the script when the panel is first opened
                injectScript();
              }
            }
          });
        } catch (e) {
          if (e instanceof SyntaxError) {
            const lines = cleanedContent.split('\n');
            console.error(`Error parsing file: ${file.url} ${e.message}. Problematic content (first 10 lines):\n${lines.slice(0, 10).join('\n')}`, e);
          } else {
            console.error('Error parsing file:', file.url, e);
          }
        }
        filesProcessed++;
        resolve();
      } else { // Otherwise, get content from resource
        try {
          file.getContent((content, encoding) => {
            if (content) {
              // Remove 'use strict' directives that can cause Acorn to throw errors
              const cleanedContent = content.replace(/['|"]use strict['|"];/g, '');
              // Log the first 10 lines of the cleaned content for debugging
              const lines = cleanedContent.split('\n');
              console.log(`Content of ${file.url} before parsing (length: ${cleanedContent.length}, first 10 lines):\n${lines.slice(0, 10).join('\n')}`);
              fileContents.push({ url: file.url, content: cleanedContent });
              try {
                const ast = acorn.parse(cleanedContent, { ecmaVersion: 2022 });
                traverse(ast, (node) => {
                  if (isEmptyRouterComponent(node)) {
                    const componentInfo = getComponentInfo(node);
                    if (componentInfo.callee) {
                      callees.add(componentInfo.callee);
                      globalCallee = componentInfo.callee;
                      console.log("CALLEEEEEE:", componentInfo.callee)
                      // // Inject the script when the panel is first opened
                      injectScript();
                    }
                  }
                });
              } catch (e) {
                if (e instanceof SyntaxError) {
                  const lines = cleanedContent.split('\n');
                  console.error(`Error parsing file: ${file.url} ${e.message}. Problematic content (first 10 lines):\n${lines.slice(0, 10).join('\n')}`, e);
                } else {
                  console.error('Error parsing file:', file.url, e);
                }
              }
            }
            filesProcessed++;
            resolve();
          });
        } catch {
          console.error(file)
        }
      }
    });
  }));
  return { fileContents, callees };
}

function findInvocations(fileContents, callees, acorn, moduleToContentMap) {
  // Remove the main regular and material containers from the DOM if they exist
  const mainRegularContainer = document.getElementById('regular-invocations-container');
  if (mainRegularContainer) mainRegularContainer.remove();
  const mainMaterialContainer = document.getElementById('material-invocations-container');
  if (mainMaterialContainer) mainMaterialContainer.remove();

  // Create a container for all modules
  const modulesContainer = document.createElement('div');
  modulesContainer.id = 'modules-container';

  // Process initial JS files (not part of modules)
  const initialJsFiles = fileContents.filter(file => !file.url.startsWith('module://'));
  if (initialJsFiles.length > 0) {
    const initialFilesDetails = document.createElement('details');
    const initialFilesSummary = document.createElement('summary');
    initialFilesSummary.textContent = 'Initial JavaScript Files';
    initialFilesDetails.appendChild(initialFilesSummary);

    const { regularInvocations, materialInvocations } = processFilesForInvocations(initialJsFiles, callees, acorn);

    regularInvocations.forEach(inv => initialFilesDetails.appendChild(inv));
    materialInvocations.forEach(inv => initialFilesDetails.appendChild(inv));

    if (regularInvocations.length > 0 || materialInvocations.length > 0) {
      modulesContainer.appendChild(initialFilesDetails);
    }
  }

  // Process each module from the map
  for (const [moduleName, moduleContent] of moduleToContentMap.entries()) {
    const moduleFile = fileContents.find(file => file.url === `module://${moduleName}`);
    if (moduleFile) {
      const { regularInvocations, materialInvocations } = processFilesForInvocations([moduleFile], callees, acorn);

      // Only add the module to the listing if it contains components
      if (regularInvocations.length > 0 || materialInvocations.length > 0) {
        const moduleDetails = document.createElement('details');
        const moduleSummary = document.createElement('summary');

        const totalComponents = regularInvocations.length + materialInvocations.length;
        let componentNames = [];
        regularInvocations.concat(materialInvocations).forEach(inv => {
          const summarySpan = inv.querySelector('summary span:last-child');
          if (summarySpan) componentNames.push(summarySpan.textContent);
        });

        moduleSummary.style.display = 'flex';
        moduleSummary.style.justifyContent = 'space-between';
        moduleSummary.style.alignItems = 'center';

        const moduleInfoSpan = document.createElement('span');
        moduleInfoSpan.textContent = `Module: ${moduleName} [${totalComponents} components]`;
        moduleSummary.appendChild(moduleInfoSpan);

        const componentPreviewSpan = document.createElement('span');
        const previewText = componentNames.join(', ');
        componentPreviewSpan.textContent = previewText.length > 20 ? previewText.substring(0, 20) + '...' : previewText;
        componentPreviewSpan.style.marginLeft = '10px'; // Add some spacing
        componentPreviewSpan.style.fontStyle = 'italic';
        componentPreviewSpan.style.color = '#888';
        moduleSummary.appendChild(componentPreviewSpan);

        moduleDetails.appendChild(moduleSummary);

        regularInvocations.forEach(inv => moduleDetails.appendChild(inv));
        materialInvocations.forEach(inv => moduleDetails.appendChild(inv));

        modulesContainer.appendChild(moduleDetails);
      }
    }
  }

  // Append the new modules container to the body or a specific parent
  // For now, let's append it after the main material container
  document.body.appendChild(modulesContainer);
}

function processFilesForInvocations(files, callees, acorn) {
  const regularInvocations = [];
  const materialInvocations = [];

  files.forEach(file => {
    try {
      console.log(`Content of ${file.url} in findInvocations before parsing (length: ${file.content.length})`);
      const ast = acorn.parse(file.content, { ecmaVersion: 2022, locations: true });
      traverse(ast, (node, parent) => {
        if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
          const calleeName = `${node.callee.object.name}.${node.callee.property.name}`;
          if (callees.has(calleeName)) {
            let title;
            let isMaterial = false;
            const firstArg = node.arguments[0];
            if (firstArg && firstArg.type === 'ObjectExpression') {
              let idProperty = firstArg.properties.find(p =>
                p.value.type === 'ArrayExpression' &&
                p.value.elements.every(e => e.type == 'ArrayExpression')
              );

              if (idProperty) {
                const idValues = idProperty.value.elements[0].elements.map(e => e.value).join(', ');
                title = `${idValues}`;
                if (title.startsWith('mat-')) {
                  isMaterial = true;
                }
              }
            }

            if (!title) {
              title = `Found invocation of ${calleeName} in ${file.url} at line ${node.loc.start.line}`;
            }

            const code = file.content.substring(node.start, node.end);
            const formattedCode = js_beautify(code, { indent_size: 2 });

            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.style.display = 'flex';

            let assignmentVar;
            if (parent && parent.type === 'AssignmentExpression' && parent.right === node) {
              if (parent.left.type === 'Identifier') {
                assignmentVar = parent.left.name;
              } else {
                assignmentVar = file.content.substring(parent.left.start, parent.left.end);
              }

              const parts = assignmentVar.split('.');
              if (parts.length > 1) {
                parts.pop();
                assignmentVar = parts.join('.');
              }
            }

            const titleSpan = document.createElement('span');
            titleSpan.textContent = title;

            if (assignmentVar) {
              details.dataset.assignmentVar = assignmentVar;
              details.dataset.isPublic = assignmentVar.startsWith('_.');

              details.addEventListener('click', (event) => {
                if (isForceRenderMode) {
                  event.preventDefault();
                  event.stopPropagation();

                  if (!sourceComponent) {
                    sourceComponent = details.dataset.assignmentVar;
                    console.log("Source component selected:", sourceComponent);
                    details.style.backgroundColor = 'rgba(255, 255, 0, 0.3)';
                    
                    document.querySelectorAll('#modules-container details[data-assignment-var]').forEach(d => {
                      if (d.dataset.isPublic !== 'true') {
                        d.style.display = 'none';
                      }
                    });
                  } else {
                    const destinationComponent = details.dataset.assignmentVar;
                    
                    if (details.dataset.isPublic !== 'true') {
                      console.error("LaunchControl: Destination must be a public component.");
                      return;
                    }
                    
                    console.log(`Swapping ${destinationComponent} with component from ${sourceComponent}`);
                    swapComponents(destinationComponent, sourceComponent);
                    
                    const forceRenderButton = document.getElementById('force-render-button');
                    isForceRenderMode = false;
                    forceRenderButton.textContent = 'Force Render';
                    document.body.style.border = 'none';
                    sourceComponent = null;
                    
                    document.querySelectorAll('#modules-container details').forEach(d => {
                      d.style.display = '';
                      d.style.backgroundColor = '';
                    });
                  }
                }
              });

              const varSpan = document.createElement('span');
              varSpan.textContent = assignmentVar;
              varSpan.style.minWidth = '150px';
              varSpan.style.flexShrink = '0';

              summary.appendChild(varSpan);
            }

            summary.appendChild(titleSpan);

            const pre = document.createElement('pre');
            const codeEl = document.createElement('code');
            codeEl.classList.add('language-js');
            codeEl.textContent = formattedCode;

            pre.appendChild(codeEl);
            details.appendChild(summary);
            details.appendChild(pre);

            if (isMaterial) {
              materialInvocations.push(details);
            } else {
              regularInvocations.push(details);
            }

            hljs.highlightElement(codeEl);
          }
        }
      });
    } catch (e) {
      if (e instanceof SyntaxError) {
        const lines = file.content.split('\n');
        console.error(`Error parsing file for invocations: ${file.url} ${e.message}. Problematic content (first 10 lines):\n${lines.slice(0, 10).join('\n')}`, e);
      } else {
        console.error('Error parsing file for invocations:', file.url, e);
      }
    }
  });
  return { regularInvocations, materialInvocations };
}

import('/acorn.mjs').then(acorn => {
  async function initializePanel() {
    chrome.devtools.inspectedWindow.getResources(async (resources) => {
      const bootstrapResource = resources.find(r => r.type === 'script' && r.url.includes('/m=_b'));

      const moduleToContentMap = await loadAndProcessModules(bootstrapResource);

      const { fileContents, callees } = await processJavaScriptResources(resources, acorn, moduleToContentMap);
      findInvocations(fileContents, callees, acorn, moduleToContentMap);
    });
  }

  initializePanel();
});

const searchInput = document.getElementById('search-input');
searchInput.addEventListener('input', () => {
  const query = searchInput.value.toLowerCase();
  const allModuleDetails = document.querySelectorAll('#modules-container > details'); // Select module details directly

  // First, hide all invocations and modules
  document.querySelectorAll('#regular-invocations-container details, #material-invocations-container details, #modules-container details details').forEach(invocation => {
    invocation.style.display = 'none';
  });
  allModuleDetails.forEach(moduleDetail => {
    moduleDetail.style.display = 'none';
  });

  // Process regular and material invocations (not inside modules)
  document.querySelectorAll('#regular-invocations-container details, #material-invocations-container details').forEach(invocation => {
    const content = invocation.textContent.toLowerCase();
    if (content.includes(query)) {
      invocation.style.display = '';
    }
  });

  // Process invocations inside modules
  allModuleDetails.forEach(moduleDetail => {
    let moduleHasVisibleInvocations = false;
    moduleDetail.querySelectorAll('details').forEach(invocation => { // Select invocations within this module
      const content = invocation.textContent.toLowerCase();
      if (content.includes(query)) {
        invocation.style.display = '';
        moduleHasVisibleInvocations = true;
      }
    });

    if (moduleHasVisibleInvocations) {
      moduleDetail.style.display = ''; // Show the module if it has visible invocations
    }
  });

  // If no query, show everything
  if (query === '') {
    document.querySelectorAll('#regular-invocations-container details, #material-invocations-container details, #modules-container details, #modules-container details details').forEach(el => {
      el.style.display = '';
    });
  }
});


function injectScript() {

  const scriptToInject = `
  console.log("HANDS ON THA WHEEL - Beginning tracking of ${globalCallee} under ${appName}");

  const targetObjectKey = "${appName}";
  if (!window[targetObjectKey]) {
    window[targetObjectKey] = {};
  }

  if (!window.varToComponentMap) {
    window.varToComponentMap = {};
  }

  window.original_creator = function(){};
  window.modded_creator = function(){};

  Object.defineProperty(window[targetObjectKey], "${globalCallee.split(".")[1]}", {
      enumerable: true,
      configurable: true,
      set: function (originalSetter){
          console.log("LaunchControl Patch: Intercepted set for ${globalCallee}. Original setter:", originalSetter);
          window.original_creator = originalSetter;
          window.modded_creator = function(a) {
              try {
                if (a?.type?.ea){
                    const str = a.type.ea.toString();
                    const lastPipeIndex = str.lastIndexOf('||');
                    const closingParenIndex = str.indexOf(')', lastPipeIndex);
                    const variableName = str.slice(lastPipeIndex + 2, closingParenIndex);
                    
                    console.log("LaunchControl Patch: Intercepted component creation for variable:", variableName);
                    const createdComponent = window.original_creator(a);
                    window.varToComponentMap[variableName] = createdComponent;
                        
                    return createdComponent;
                }
              } catch (e) {
                console.error("LaunchControl Patch: Error in patched ${globalCallee} function:", e);
              }
              // Fallback
              return window.original_creator(a);
          }
      },
      get: function () {
          // Return the patched function if it exists, otherwise the original
          return window.modded_creator || window.original_creator;
      }
  });
  console.log("LaunchControl Patch: Property ${globalCallee} on object", targetObjectKey, "is now being watched.");
  `;

  chrome.devtools.inspectedWindow.eval(
    scriptToInject,
    function(result, isException) {
      console.log(scriptToInject)
      if (isException) {
        console.error("LaunchControl: Failed to inject script:", isException);
      } else {
        console.log("LaunchControl: Script injected successfully.");
      }
    }
  );
}
chrome.devtools.inspectedWindow.eval(`WIZ_global_data["b5W2zf"]`, function(res, exception){
  appName = res;
  console.log(appName)
})
// And inject it again every time the page navigates
chrome.devtools.network.onNavigated.addListener(function() {
  console.log("LaunchControl: Page navigated, re-injecting script.");
  injectScript(window.callee);
});

const forceRenderButton = document.getElementById('force-render-button');
forceRenderButton.addEventListener('click', () => {
  isForceRenderMode = !isForceRenderMode;
  if (isForceRenderMode) {
    forceRenderButton.textContent = 'Cancel Force Render';
    document.body.style.border = '2px solid red';
    sourceComponent = null;
  } else {
    forceRenderButton.textContent = 'Force Render';
    document.body.style.border = 'none';
    sourceComponent = null;
    document.querySelectorAll('#modules-container details').forEach(d => {
      d.style.display = '';
      d.style.backgroundColor = '';
    });
  }
});
