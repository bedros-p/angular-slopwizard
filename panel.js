function traverse(node, callback) {
  if (!node) return;
  callback(node);
  for (const key in node) {
    if (node.hasOwnProperty(key)) {
      const child = node[key];
      if (typeof child === 'object' && child !== null) {
        if (Array.isArray(child)) {
          child.forEach(c => traverse(c, callback));
        } else {
          traverse(child, callback);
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
        const wbProperty = properties.find(p => p.key.name === 'Wb');
        if (wbProperty && wbProperty.value.type === 'ArrayExpression') {
          const elements = wbProperty.value.elements;
          if (elements.length === 1 && elements[0].type === 'Literal' && elements[0].value === 'emptyRouterOutlet') {
            return true;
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

import('/acorn.mjs').then(acorn => {
  chrome.devtools.inspectedWindow.getResources((resources) => {
    const jsFiles = resources.filter(file => file.type === 'script');
    const fileContents = [];
    const callees = new Set();
    let filesProcessed = 0;

    jsFiles.forEach(file => {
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
        if (filesProcessed === jsFiles.length) {
          findInvocations();
        }
      });
    });

    function findInvocations() {
      const container = document.getElementById('invocations-container');
      fileContents.forEach(file => {
        try {
          const ast = acorn.parse(file.content, {ecmaVersion: 2020, locations: true});
          traverse(ast, (node) => {
            if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
              const calleeName = `${node.callee.object.name}.${node.callee.property.name}`;
              if (callees.has(calleeName)) {
                let title = `Found invocation of ${calleeName} in ${file.url} at line ${node.loc.start.line}`;
                const firstArg = node.arguments[0];
                if (firstArg && firstArg.type === 'ObjectExpression') {
                  let idProperty = firstArg.properties.find(p => 
                    p.value.type === 'ArrayExpression' && 
                    p.value.elements.every(e => e.type == 'ArrayExpression') // e.type === 'Literal' && typeof e.value === 'string')
                  )
                  

                  if (idProperty) {
                    // const idName = idProperty.key.name;
                    const idValues = idProperty.value.elements[0].elements.map(e => e.value).join(', ');
                    title = `${idValues}`;
                  }
                }

                const code = file.content.substring(node.start, node.end);
                const formattedCode = js_beautify(code, { indent_size: 2 });

                const details = document.createElement('details')
                const summary = document.createElement('summary');
                summary.textContent = title;

                const pre = document.createElement('pre');
                const codeEl = document.createElement('code');
                codeEl.classList.add('language-js');
                codeEl.textContent = formattedCode;

                pre.appendChild(codeEl);
                details.appendChild(summary);
                details.appendChild(pre);
                container.appendChild(details);

                hljs.highlightElement(codeEl);
              }
            }
          });
        } catch (e) {
          console.error('Error parsing file for invocations:', file.url, e);
        }
      });
    }
  });
});
