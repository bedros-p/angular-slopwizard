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

function isAngularComponent(node) {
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
    const loadedModuleContents = []; // New array to store loaded module contents

    if (!bootstrapResource) {
        console.log("No /m=_b resource found. Can't proceed with module loading.");
        return loadedModuleContents; // Return empty array if no bootstrap resource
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
        moduleManagerSegments.splice(amIndex + 1, 0, 'dg=0');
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

        const match = scriptContent.match(/_._ModuleManager_initialize\s*\(\s*''\s*,\s*(\[.*?\])/);
        if (match && match[1]) {
            let moduleList;
            try {
                moduleList = JSON.parse(match[1].replace(/'/g, '"'));
                console.log("Found Module List:", moduleList);

                let modulesToLoad = moduleList.length;
                if (modulesToLoad === 0) {
                    return loadedModuleContents; // Return if no modules to load
                }

                // Fetch all modules concurrently and store their content
                await Promise.all(moduleList.map(async moduleId => {
                    const moduleUrl = new URL(bootstrapResource.url);
                    const moduleSegments = [...baseSegments, `m=${moduleId}`];
                    moduleUrl.pathname = '/' + moduleSegments.join('/');
                    const fullModuleUrl = moduleUrl.toString();

                                        try {

                                                                    const moduleScriptContent = await new Promise((resolveModule, rejectModule) => {

                                                                        console.log("Fetching module URL:", fullModuleUrl); // Log the URL

                                                                        chrome.devtools.inspectedWindow.eval(`fetch('${fullModuleUrl}').then(response => response.text())`, { promise: true }, (result, isException) => {

                                                                            console.log("Eval result for module", fullModuleUrl, ":", result ? "Content received" : "Empty content", "isException:", isException); // Log eval result

                                                                            if (isException) {

                                                                                rejectModule(isException);

                                                                            } else if (!result) {

                                                                                rejectModule("Empty content from fetch");

                                                                            } else {

                                                                                resolveModule(result);

                                                                            }

                                                                        });

                                                                    });

                                            loadedModuleContents.push({ url: fullModuleUrl, content: moduleScriptContent });

                                        } catch (e) {

                                            console.error(`Error fetching module ${moduleId} from ${fullModuleUrl}:`, e); // Log URL in error

                                        }
                }));

            } catch (e) {
                console.error("Error parsing moduleList:", e);
            }
        } else {
            console.error("Could not find moduleList in module manager script.");
        }
    } catch (e) {
        console.error("Error fetching module manager script:", e);
    }
    return loadedModuleContents; // Return the collected module contents
}

async function processJavaScriptResources(resources, acorn, additionalModuleContents) {
    const initialJsFiles = resources.filter(file => file.type === 'script');
    const allFilesToProcess = [...initialJsFiles, ...additionalModuleContents.map(module => ({ url: module.url, content: module.content }))];
    const fileContents = [];
    const callees = new Set();
    let filesProcessed = 0;

    await Promise.all(allFilesToProcess.map(file => {
        return new Promise(resolve => {
            // If the file already has content (from additionalModuleContents), use it directly
            if (file.content) {
                fileContents.push({url: file.url, content: file.content});
                try {
                    const ast = acorn.parse(file.content, {ecmaVersion: 2020});
                    traverse(ast, (node) => {
                        if (isAngularComponent(node)) {
                            const componentInfo = getComponentInfo(node);
                            if (componentInfo.callee) {
                                callees.add(componentInfo.callee);
                            }
                        }
                    });
                } catch (e) {
                    console.error('Error parsing file:', file.url, e);
                }
                filesProcessed++;
                resolve();
            } else { // Otherwise, get content from resource
                file.getContent((content, encoding) => {
                    if (content) {
                        fileContents.push({url: file.url, content: content});
                        try {
                            const ast = acorn.parse(content, {ecmaVersion: 2020});
                            traverse(ast, (node) => {
                                if (isAngularComponent(node)) {
                                    const componentInfo = getComponentInfo(node);
                                    if (componentInfo.callee) {
                                        callees.add(componentInfo.callee);
                                    }
                                }
                            });
                        } catch (e) {
                            console.error('Error parsing file:', file.url, e);
                        }
                    }
                    filesProcessed++;
                    resolve();
                });
            }
        });
    }));
    return { fileContents, callees };
}

function findInvocations(fileContents, callees, acorn) {
  const regularContainer = document.getElementById('regular-invocations-container');
  const materialContainer = document.getElementById('material-invocations-container');
  fileContents.forEach(file => {
    try {
      const ast = acorn.parse(file.content, {ecmaVersion: 2020, locations: true});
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
                p.value.elements.every(e => e.type == 'ArrayExpression') // e.type === 'Literal' && typeof e.value === 'string')
              )
              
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
                materialContainer.appendChild(details);
            } else {
                regularContainer.appendChild(details);
            }

            hljs.highlightElement(codeEl);
          }
        }
      });
    } catch (e) {
      console.error('Error parsing file for invocations:', file.url, e);
    }
  });
}

import('/acorn.mjs').then(acorn => {
  async function initializePanel() {
    chrome.devtools.inspectedWindow.getResources(async (resources) => {
      const bootstrapResource = resources.find(r => r.type === 'script' && r.url.includes('/m=_b'));

      const loadedModuleContents = await loadAndProcessModules(bootstrapResource);

      const { fileContents, callees } = await processJavaScriptResources(resources, acorn, loadedModuleContents);
      findInvocations(fileContents, callees, acorn);
    });
  }

  initializePanel();
});

const searchInput = document.getElementById('search-input');
searchInput.addEventListener('input', () => {
    const query = searchInput.value.toLowerCase();
    const allInvocations = document.querySelectorAll('#regular-invocations-container details, #material-invocations-container details');
    
    allInvocations.forEach(invocation => {
        const content = invocation.textContent.toLowerCase();
        if (content.includes(query)) {
            invocation.style.display = '';
        } else {
            invocation.style.display = 'none';
        }
    });
});