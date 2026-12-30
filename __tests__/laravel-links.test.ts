/**
 * Links a Laravel app depends on that no plain call spells out. Each case
 * indexes a small project for real and reads the edges back.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GraphCall } from '../src';
import { ToolHandler } from '../src/mcp/tools';
import { wordpressFixture } from './wordpress-fixture';

const project = wordpressFixture();
beforeEach(project.setup);
afterEach(project.teardown);

/** Every edge of one kind as `source -> target`; `withFile` prefixes each end with its file. */
async function edges(kind: string = 'calls', withFile = false): Promise<string[]> {
  const indexed = GraphCall.isInitialized(project.dir());
  const cg = indexed ? await GraphCall.open(project.dir()) : await GraphCall.init(project.dir(), { silent: true });
  if (!indexed) await cg.indexAll();
  const rows = (cg as any).db.db
    .prepare(
      `SELECT s.qualified_name sq, s.name sn, s.kind sk, s.file_path sf,
              t.qualified_name tq, t.name tn, t.kind tk, t.file_path tf
       FROM edges e JOIN nodes s ON s.id = e.source JOIN nodes t ON t.id = e.target WHERE e.kind = ?`,
    )
    .all(kind) as Record<string, string>[];
  cg.close?.();
  const label = (k: string, name: string, qualified: string, file: string) =>
    (withFile ? `${file} ` : '') + (k === 'method' ? qualified : name);
  return rows.map((r) => `${label(r.sk!, r.sn!, r.sq!, r.sf!)} -> ${label(r.tk!, r.tn!, r.tq!, r.tf!)}`).sort();
}

describe('a Laravel app in a subfolder of the repo', () => {
  /** An app under `prefix` with a route file, an api route file and a `UserController`. */
  function app(prefix: string) {
    project.write(`${prefix}artisan`, '#!/usr/bin/env php\n');
    project.write(`${prefix}app/Http/Controllers/UserController.php`, `<?php
namespace App\\Http\\Controllers;

class UserController {
  public function index() { return []; }
  public function show() { return []; }
}
`);
    project.write(`${prefix}routes/web.php`, `<?php
use App\\Http\\Controllers\\UserController;

Route::get('/users', [UserController::class, 'index']);
Route::get('/users/one', 'UserController@show');
Route::resource('people', UserController::class);
`);
    project.write(`${prefix}routes/api.php`, `<?php
Route::get('/ping', fn () => 'pong');
`);
  }

  it('has routes, linked to its own controller and mounted under its own /api', async () => {
    app('apps/shop/');
    app('apps/admin/');
    const links = (await edges('references', true)).filter((e) => e.includes('routes/web.php'));
    for (const prefix of ['apps/shop/', 'apps/admin/']) {
      const mine = links.filter((e) => e.startsWith(`${prefix}routes/`));
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine.every((e) => e.includes(`-> ${prefix}app/Http/Controllers/UserController.php`))).toBe(true);
      expect(mine.some((e) => e.includes('GET /users ->') && e.endsWith('UserController::index'))).toBe(true);
      expect(mine.some((e) => e.endsWith('UserController::show'))).toBe(true);
    }
    const names = await routeNames();
    expect(names.filter((n) => n === 'GET /api/ping')).toHaveLength(2);
  });

  it('does not borrow the other app\'s controller', async () => {
    app('apps/shop/');
    project.write('apps/admin/artisan', '');
    project.write('apps/admin/routes/web.php', `<?php
Route::get('/users', 'UserController@index');
Route::resource('people', 'UserController');
`);
    const links = await edges('references', true);
    expect(links.filter((e) => e.startsWith('apps/admin/'))).toEqual([]);
    const imported = await edges('imports', true);
    expect(imported.filter((e) => e.startsWith('apps/admin/') && e.includes('apps/shop/'))).toEqual([]);
  });
});

async function routeNames(): Promise<string[]> {
  const cg = await GraphCall.open(project.dir());
  const rows = (cg as any).db.db.prepare(`SELECT name FROM nodes WHERE kind = 'route'`).all() as { name: string }[];
  cg.close?.();
  return rows.map((r) => r.name);
}

/** Services with a same-named `run` on each, so a guess by name has namesakes to take. */
function services() {
  project.write('app/Services/BaseService.php', `<?php
namespace App\\Services;

class BaseService {
  public function boot() { return 1; }
}
`);
  for (const name of ['ReportTool', 'MoneyTool', 'ParcelTool']) {
    project.write(`app/Services/${name}.php`, `<?php
namespace App\\Services;

class ${name} extends BaseService {
  public function run() { return 1; }
}
`);
  }
  project.write('app/Services/QuietTool.php', `<?php
namespace App\\Services;

class QuietTool {
  public function hush() { return 1; }
}
`);
}

/** `calls` edges from the methods of `Runner`. */
async function runnerCalls(body: string): Promise<string[]> {
  services();
  project.write('app/Runner.php', `<?php
namespace App;

use App\\Services\\ReportTool;
use App\\Services\\MoneyTool;
use App\\Services\\ParcelTool;
use App\\Services\\QuietTool;

class Runner {
${body}
}
`);
  return (await edges()).filter((e) => e.startsWith('App::Runner::')).map((e) => e.replace(/App(\\Services)?::/g, ''));
}

describe('a call on what the container builds', () => {
  it('reaches the method of the named class, inherited ones too', async () => {
    const calls = await runnerCalls(`
  public function a() { app(ReportTool::class)->run(); }
  public function b() { resolve(MoneyTool::class)->run(); }
  public function c() { $this->app->make(ParcelTool::class)->run(); }
  public function d() { app(\\App\\Services\\ReportTool::class, ['x' => 1])->boot(); }
  public function e() { app(QuietTool::class)->run(); }
`);
    expect(calls).toEqual([
      'Runner::a -> ReportTool::run',
      'Runner::b -> MoneyTool::run',
      'Runner::c -> ParcelTool::run',
      'Runner::d -> BaseService::boot',
    ]);
  });
});

describe('a variable holding what the container builds', () => {
  it('is typed by the assignment, never by its name', async () => {
    const calls = await runnerCalls(`
  public function a() {
    $tool = app(MoneyTool::class);
    $tool->run();
  }
  public function b() {
    $report = resolve(ParcelTool::class);
    if (true) { $report->run(); }
  }
  public function c() {
    $tool = app(QuietTool::class);
    $tool->run();
  }
  public function d() {
    $tool = $this->app->make(
      ReportTool::class
    );
    $tool->boot();
  }
`);
    expect(calls).toEqual([
      'Runner::a -> MoneyTool::run',
      'Runner::b -> ParcelTool::run',
      'Runner::d -> BaseService::boot',
    ]);
  });
});

describe('a call on what a getter returns', () => {
  it('follows the declared return type', async () => {
    const calls = await runnerCalls(`
  private function money(): MoneyTool { return app(MoneyTool::class); }
  private function parcel(string $at = ')'): ?\\App\\Services\\ParcelTool { return null; }
  private function quiet(): QuietTool { return new QuietTool(); }
  private function self(): static { return $this; }
  public function go() { return 1; }

  public function a() { $this->money()->run(); }
  public function b() { $this->parcel('x')->boot(); }
  public function c() { $this->quiet()->run(); }
  public function d() { $this->self()->go(); }
`);
    expect(calls.filter((c) => !/-> Runner::(money|parcel|quiet|self)$/.test(c))).toEqual([
      'Runner::a -> MoneyTool::run',
      'Runner::b -> BaseService::boot',
      'Runner::d -> Runner::go',
    ]);
  });
});

/** Every synthesized Laravel edge as `source -> target [kind of wiring]`. */
async function wired(): Promise<string[]> {
  const found: string[] = [];
  for (const by of ['laravel-job', 'laravel-event', 'laravel-middleware']) {
    for (const e of await project.edges(by)) found.push(`${e.replace(/App(\\[\w\\]+)?::/g, '')} [${by.slice('laravel-'.length)}]`);
  }
  return found.sort();
}

/** A class with a `handle` taking `param`. */
function handler(rel: string, namespace: string, name: string, param = '') {
  project.write(rel, `<?php
namespace ${namespace};

class ${name} {
  public function handle(${param}) { return 1; }
}
`);
}

describe('code Laravel starts', () => {
  it('links dispatched jobs, events and scheduled commands to their handle', async () => {
    project.write('artisan', '');
    handler('app/Jobs/SendInvoice.php', 'App\\Jobs', 'SendInvoice');
    handler('app/Console/Commands/PruneOrders.php', 'App\\Console\\Commands', 'PruneOrders');
    handler('app/Listeners/NotifyBuyer.php', 'App\\Listeners', 'NotifyBuyer', 'OrderShipped $event');
    project.write('app/Events/OrderShipped.php', `<?php
namespace App\\Events;

class OrderShipped {}
`);
    project.write('app/Orders.php', `<?php
namespace App;

use App\\Events\\OrderShipped;
use App\\Jobs\\SendInvoice;
use Illuminate\\Support\\Facades\\Event;

class Orders {
  public function a() { SendInvoice::dispatch(1); }
  public function b() { SendInvoice::dispatchIf(true, 1); }
  public function c() { dispatch(new SendInvoice(1)); }
  public function d() { OrderShipped::dispatch(); }
  public function e() { Event::dispatch(new OrderShipped()); }
  public function f() { event(new OrderShipped()); }
}
`);
    project.write('app/Console/Kernel.php', `<?php
namespace App\\Console;

use App\\Console\\Commands\\PruneOrders;

class Kernel {
  protected function schedule($schedule) { $schedule->command(PruneOrders::class)->daily(); }
}
`);
    project.write('routes/console.php', `<?php
use App\\Jobs\\SendInvoice;
use Illuminate\\Support\\Facades\\Schedule;

Schedule::job(new SendInvoice)->hourly();
`);
    expect(await wired()).toEqual([
      'Kernel::schedule -> PruneOrders::handle [job]',
      'Orders::a -> SendInvoice::handle [job]',
      'Orders::b -> SendInvoice::handle [job]',
      'Orders::c -> SendInvoice::handle [job]',
      'Orders::d -> NotifyBuyer::handle [event]',
      'Orders::e -> NotifyBuyer::handle [event]',
      'Orders::f -> NotifyBuyer::handle [event]',
      'console.php -> SendInvoice::handle [job]',
    ]);
  });

  it('links routes to the middleware they name, each app to its own', async () => {
    for (const [app, aliases] of [
      ['one/', ['bootstrap/app.php', `<?php
use App\\Http\\Middleware\\EnsureRole;

return Application::configure()->withMiddleware(function ($middleware) {
  $middleware->alias([
    'role' => EnsureRole::class,
  ]);
});
`]],
      ['two/', ['app/Http/Kernel.php', `<?php
namespace App\\Http;

class Kernel {
  protected $middlewareAliases = [
    'role' => \\App\\Http\\Middleware\\EnsureRole::class,
  ];
}
`]],
    ] as const) {
      project.write(`${app}artisan`, '');
      project.write(`${app}${aliases[0]}`, aliases[1]);
      handler(`${app}app/Http/Middleware/EnsureRole.php`, 'App\\Http\\Middleware', 'EnsureRole', '$request, $next');
    }
    handler('one/app/Http/Middleware/Audit.php', 'App\\Http\\Middleware', 'Audit', '$request, $next');
    project.write('one/routes/web.php', `<?php
use App\\Http\\Middleware\\Audit;

Route::get('/a', fn () => 1)->name('a')->middleware('role:admin');
Route::middleware(['auth', 'role'])->group(function () {
  Route::get('/b', fn () => 2);
});
Route::group(['middleware' => [Audit::class]], function () {
  Route::get('/c', fn () => 3);
});
Route::get('/d', fn () => 4);
`);
    project.write('two/routes/web.php', `<?php
Route::get('/e', fn () => 5)->middleware('role');
`);
    const links = await wired();
    expect(links).toEqual([
      'GET /a -> EnsureRole::handle [middleware]',
      'GET /b -> EnsureRole::handle [middleware]',
      'GET /c -> Audit::handle [middleware]',
      'GET /e -> EnsureRole::handle [middleware]',
    ]);
    const files = (await edges('calls', true)).filter((e) => e.includes('EnsureRole'));
    expect(files.filter((e) => e.startsWith('one/') && e.includes('-> one/'))).toHaveLength(2);
    expect(files.filter((e) => e.startsWith('two/') && e.includes('-> two/'))).toHaveLength(1);
  });
});

describe('Eloquent local scopes', () => {
  it('are linked only where the model is known', async () => {
    project.write('app/Models/Invoice.php', `<?php
namespace App\\Models;

class Invoice {
  public function scopeDue($query) { return $query->whereNull('paid_at'); }
  public function scopeLate($query) { $query->due(); return $query; }
  public function refresh() { return self::due(); }
}
`);
    project.write('app/Models/Customer.php', `<?php
namespace App\\Models;

class Customer {
  public function open() { return 1; }
}
`);
    project.write('app/Billing.php', `<?php
namespace App;

use App\\Models\\Invoice;
use App\\Models\\Customer;

class Billing {
  public function a() { return Invoice::due(); }
  public function b() { return Invoice::query()->where('x', fn ($q) => $q->x())->latest()->due()->get(); }
  public function c(Invoice $invoice) { return $invoice->late(); }
  public function d() { return Invoice::find(1)->customer()->due(); }
  public function e($thing) { return $thing->due(); }
  public function f(Customer $customer) { return $customer->due(); }
  public function g() { return Customer::due(); }
}
`);
    const calls = (await edges())
      .filter((e) => /scope(Due|Late)$/.test(e))
      .map((e) => e.replace(/App(\\Models)?::/g, ''));
    expect(calls).toEqual([
      'Billing::a -> Invoice::scopeDue',
      'Billing::b -> Invoice::scopeDue',
      'Billing::c -> Invoice::scopeLate',
      'Invoice::refresh -> Invoice::scopeDue',
      'Invoice::scopeLate -> Invoice::scopeDue',
    ]);
  });
});

describe('a controller held in a variable', () => {
  it('is the handler of the routes naming the variable', async () => {
    project.write('artisan', '');
    for (const name of ['PostController', 'PageController']) {
      project.write(`app/Http/Controllers/${name}.php`, `<?php
namespace App\\Http\\Controllers;

class ${name} {
  public function show() { return 1; }
}
`);
    }
    project.write('routes/web.php', `<?php
use App\\Http\\Controllers\\PostController;
use App\\Http\\Controllers\\PageController;

$c = PostController::class;
Route::get('/a', [$c, 'show']);
$c = PageController::class;
Route::get('/b', [$c, 'show']);
Route::get('/c', [$unknown, 'show']);
`);
    const links = (await edges('references')).filter((e) => e.startsWith('GET'));
    expect(links).toEqual([
      'GET /a -> App\\Http\\Controllers::PostController::show',
      'GET /b -> App\\Http\\Controllers::PageController::show',
    ]);
  });
});

describe('a typed parameter read further down a long method', () => {
  it('keeps its type past lines that only mention the variable', async () => {
    const calls = await runnerCalls(`
  public function handle(MoneyTool $job) {
    echo $job->label();
    $copy = clone $job;
    $first = (int) $job->run();
    print $job;
    $second = $job->run() ? (string) $job->run() : null;
    if ($copy instanceof $job) { throw $job; }
    $third = (float) $job->run();
  }
`);
    expect(calls).toContain('Runner::handle -> MoneyTool::run');
    const cg = await GraphCall.open(project.dir());
    const left = (cg as any).db.db.prepare(`SELECT reference_name n FROM unresolved_refs WHERE reference_name = 'job.run'`).all();
    cg.close?.();
    expect(left).toEqual([]);
  });
});

describe('global middleware, chained jobs and a job sent twice', () => {
  const handle = (ns: string, name: string) => `<?php
namespace ${ns};
class ${name} {
  public function handle() {}
}
`;

  it('reaches each handle, and not a middleware that is removed', async () => {
    project.write('artisan', '');
    project.write('app/Http/Middleware/Stamp.php', handle('App\\Http\\Middleware', 'Stamp'));
    project.write('app/Http/Middleware/Old.php', handle('App\\Http\\Middleware', 'Old'));
    project.write('app/Jobs/Pack.php', handle('App\\Jobs', 'Pack'));
    project.write('app/Jobs/Ship.php', handle('App\\Jobs', 'Ship'));
    project.write('bootstrap/app.php', `<?php
use App\\Http\\Middleware\\Stamp;
use App\\Http\\Middleware\\Old;

return Application::configure()
  ->withMiddleware(function ($middleware) {
    $middleware->append(Stamp::class);
    $middleware->web(remove: [Old::class]);
  })->create();
`);
    project.write('app/Orders.php', `<?php
namespace App;
use App\\Jobs\\Pack;
use App\\Jobs\\Ship;

class Orders {
  public function all($ids) {
    $jobs = [];
    foreach ($ids as $id) {
      $jobs[] = new Pack($id);
    }
    Bus::chain($jobs)->dispatch();
  }
  public function twice() {
    Ship::dispatch(1);
    Ship::dispatch(2);
  }
}
`);
    const sent = (await edges('calls')).filter((e) => e.endsWith('::handle')).map((e) => e.replace(/\S*?(\w+::\w+)$/, '$1').replace(/^\S*::(?=\w+::\w+ ->)/, ''));
    expect(sent.filter((e) => e.includes('Ship::handle'))).toHaveLength(2);
    expect(sent.filter((e) => e.includes('Pack::handle'))).toHaveLength(1);
    expect(sent.filter((e) => e.includes('Stamp::handle'))).toEqual([expect.stringContaining('app.php')]);
    expect(sent.filter((e) => e.includes('Old::handle'))).toEqual([]);
  });
});

describe('a Laravel app beside another PHP program', () => {
  beforeEach(() => {
    project.write('composer.json', '{"require":{"laravel/framework":"^11.0"}}');
    project.write('artisan', '#!/usr/bin/env php\n');
    project.write('other/inc/helpers.php', '<?php\nfunction config($k) { return $k; }\nfunction e($v) { return $v; }\nfunction show() { return e(config("x")); }\n');
    for (const name of ['TraceId', 'ForceJson', 'CloseShop', 'Names', 'Authenticate']) {
      project.write(`app/Http/Middleware/${name}.php`, `<?php\nnamespace App\\Http\\Middleware;\nclass ${name} { public function handle($request, $next) { return $next($request); } }\n`);
    }
    project.write('bootstrap/app.php', `<?php
use App\\Http\\Middleware\\{ForceJson, CloseShop, Names, TraceId, Authenticate};
return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(api: __DIR__.'/../routes/api.php')
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->append(TraceId::class);
        $middleware->api(prepend: [ForceJson::class]);
        $middleware->alias(['auth' => Authenticate::class, 'names' => Names::class, 'shop' => CloseShop::class]);
    })->create();
`);
    project.write('routes/api.php', `<?php
use App\\Http\\Controllers\\ReviewController;
Route::middleware(['shop'])->group(function () {
    Route::middleware(['names', 'auth'])->group(function () {
        Route::put('/review/{id}', [ReviewController::class, 'update']);
    });
});
`);
    project.write('app/Http/Requests/StoreReviewRequest.php', '<?php\nnamespace App\\Http\\Requests;\nuse Illuminate\\Foundation\\Http\\FormRequest;\nclass StoreReviewRequest extends FormRequest { public function rules() { return []; } }\n');
    project.write('app/Http/Requests/UpdateReviewRequest.php', '<?php\nnamespace App\\Http\\Requests;\nuse Illuminate\\Foundation\\Http\\FormRequest;\nclass UpdateReviewRequest extends FormRequest { public function validated($key = null, $default = null) { return []; } }\n');
    project.write('app/Http/Controllers/ReviewController.php', `<?php
namespace App\\Http\\Controllers;
use App\\Http\\Requests\\StoreReviewRequest;
use App\\Http\\Requests\\UpdateReviewRequest;
class ReviewController {
    public function store(StoreReviewRequest $request) { return [$request->validated(), config('app.name'), e('x')]; }
    public function update(UpdateReviewRequest $request) { return $request->validated(); }
}
`);
    project.write('app/Models/Review.php', '<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Review extends Model { protected $table = "shop_reviews"; }\n');
    project.write('database/migrations/2026_01_01_000000_create_shop_reviews.php', '<?php\nreturn new class extends Migration {\n  public function up() {\n    Schema::create("shop_reviews", function (Blueprint $table) { $table->id(); });\n  }\n};\n');
  });

  it('links a call to the method its class has, never to the one a sibling overrides', async () => {
    const calls = (await edges()).filter((e) => e.includes('validated'));
    expect(calls).toEqual(['App\\Http\\Controllers::ReviewController::update -> App\\Http\\Requests::UpdateReviewRequest::validated']);
  });

  it('keeps the framework’s helpers apart from another program’s functions', async () => {
    const calls = (await edges()).filter((e) => /-> (?:config|e)$/.test(e));
    expect(calls).toEqual(['show -> config', 'show -> e']);
  });

  it('shows a request’s middleware in the order Laravel runs it, and a table with its model', async () => {
    const cg = await GraphCall.init(project.dir(), { silent: true });
    await cg.indexAll();
    const explore = async (query: string) => (await new ToolHandler(cg).execute('graphcall_explore', { query })).content?.[0]?.text ?? '';
    const flow = await explore('PUT /api/review/{id}');
    const table = await explore('shop_reviews');
    cg.close();
    expect([...flow.matchAll(/^- (\w+)::handle/gm)].map((m) => m[1])).toEqual(['TraceId', 'ForceJson', 'Authenticate', 'CloseShop', 'Names']);
    expect(table).toContain('is the model of database table `shop_reviews`');
    expect(table).toContain('creates database table `shop_reviews`');
  });
});
