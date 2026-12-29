# GraphCall

**Call graphs for AI coding agents.** GraphCall indexes your project into a local graph of symbols, calls and references, then serves it to your agent over MCP. The agent asks one question and gets the relevant source and call paths, instead of searching file by file.

Everything runs on your machine. No usage data is sent anywhere.

## Install

There is no published release yet, so build from source. You need Node.js 22.12 or later (below 25).

```bash
git clone https://github.com/hossein-webdev/graphcall.git
cd graphcall
npm ci
npm run build
npm link            # puts `graphcall` on your PATH
```

## Use

```bash
graphcall install         # connect GraphCall to your agent(s)
cd your-project
graphcall init            # build the graph; it then stays in sync as files change
```

Restart your agent. The index lives in `.graphcall/` inside the project.

| Command | What it does |
|---|---|
| `graphcall status` | Show the state of the index |
| `graphcall query <name>` | Find symbols |
| `graphcall explore <question>` | Relevant source plus the call paths between it |
| `graphcall callers <symbol>` | Who calls it |
| `graphcall callees <symbol>` | What it calls |
| `graphcall impact <symbol>` | What a change could affect |
| `graphcall affected <files>` | Tests affected by changed files |
| `graphcall uninit` | Remove a project's index |
| `graphcall uninstall` | Remove GraphCall from your agents |

Run `graphcall --help` for the full list.

## WordPress and PHP

WordPress code mostly connects through strings, which leaves functions looking unused. GraphCall follows these links:

| You write | GraphCall links |
|---|---|
| `add_action('init', 'boot')`, `add_filter`, `add_shortcode` | the hook registration to the function or method |
| `do_action('x')`, `apply_filters('x')` | the call to every function hooked on `x` |
| `action: 'demo_save'` in JavaScript | the request to the `wp_ajax_demo_save` handler |
| `register_rest_route(...)` | the route to its callbacks, and `fetch` / `apiFetch` calls to the route |
| `get_template_part`, `wc_get_template` | the call to the template file |
| `$widgets_manager->register(new My_Widget())` | the registration to the widget's `register_controls` and `render` |
| `$this->add_control('x', ...)` in an Elementor widget | the method adding it, and every `get_settings_for_display()['x']` read, to the control `x` |
| `get_option('x')`, `update_post_meta($id, 'x', ...)`, `set_transient('x', ...)` | each function to the key `x`, as a read or a write |

`graphcall wp-report` lists candidates to check: unused functions, your own hooks that are registered but never fired (or fired with no listener), and REST routes anyone can call.

Hook names, routes, template paths and data keys must be plain strings; names built at run time link nothing. `wc_get_template_part` is not covered yet.

## Languages

TypeScript, JavaScript, ArkTS, Python, Go, Rust, Java, C#, VB.NET, PHP, Ruby, C, C++, Objective-C, Metal, CUDA, Swift, Kotlin, Scala, Dart, Svelte, Vue, Astro, Liquid, Pascal/Delphi, Lua, Luau, R, CFML, COBOL, Erlang, Solidity, Terraform/OpenTofu, Nix, Prisma and SQL. JavaScript inside HTML pages is read too, and stylesheets are covered by the text search.

## Credits and license

GraphCall is a fork of [CodeGraph](https://github.com/colbymchenry/codegraph) by Colby McHenry, who wrote the engine. It is an independent project, not affiliated with or endorsed by the original author.

MIT licensed. See [LICENSE](LICENSE).
