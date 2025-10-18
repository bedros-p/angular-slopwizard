NgControlFlow elements can probably be modified to force around conditional rendering

NgStandalone string takes you to the component creator variable

angular component definition
can be found through emptyRouterOutlet, guaranteed existence in all things (app-root is user defined, emptyRouterOutlet will be there thanx to the routing shit they use)

```js
Rm.ua = _.Bh({
            type: Rm,
            la: [["ng-component"]],
            Wb: ["emptyRouterOutlet"],
            sa: 1,
            ta: 0,
            template: function(a) {
                a & 1 && _.O(0, "router-outlet")
            },
            dependencies: [_.cz],
            yb: 2
        });
```

`_.Bh` defines a component

go thru AST to get `_.Bh` and get all the component definitions - done so far

hijack `_.Bh` to then swap what the user wants - hijacked but cant swap yet

But `_` wopnt be defined - it will instead be window.default_InternalNameOfService, which will always be in `WIZ_global_data["b5W2zf"]`

Replace `_` with `WIZ_global_data["b5W2zf"]`

scriptlet i hacked up 

```js
const swaps = {}
if (!window.varToComponentMap) window.varToComponentMap = {}

if (!window.ran) {
    const original = default_MakerSuite.Bh;

    default_MakerSuite.Bh = function(a) {
        const eaConstructor = "new (a||"
        // console.log(!(a?.type?.ea?.toString()?.split("(a)").at(1)))
        const stringified = a.type.ea.toString().split("(a)")[1]
        const startOfVariable = stringified.indexOf(eaConstructor)+eaConstructor.length
        const endOfVariable = stringified.indexOf(")")
        const variableName = stringified.slice(startOfVariable, endOfVariable)
        console.log(variableName)
        const createdComponent = original(a)
        window.varToComponentMap[variableName] = createdComponent
            
        return createdComponent
        
    }
    window.ran = true
}
```

varToComponentMap, the key being whatever variable the user wants to override

but then swapping is tough
how do i handle this because
I'd have to get all modules to load into memory so that all invocations of _.Bh are fully in there
what i was planning to do is 

in the hijacked call, if the variableName is found as a key in swap, it would look up the value in varToComponentMap and return that instead of original(a)

but that requires varToComponentMap to have the wanted variable loaded in memory
getting it in memory isnt a problem if i can load all the modules
but the problem is that it'll have to hijack the component before allat
i could probably put a hold on a swapped element till all modules are loaded but its all lazyloaded idfk 

MAYBE!!! THIS IS PROMISING!! WORK BACKWARDS FORM THE NgControlFlow components!! 

.D opens .Ie or something, anywaqys, its used like so:

_.D(1,vAd)

The easy route is to replace global ones - default_makersuite.thing = map[key]
Which leaves only loading it all into memory?

Also, fix the hijacking toString to work well with JS files from override content - has newlines and all.