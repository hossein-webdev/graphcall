/** Elementor: a widget registration reaches its methods; a control id reaches its readers. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { wordpressFixture } from './wordpress-fixture';

describe('Elementor widgets', () => {
  const fx = wordpressFixture();
  beforeEach(fx.setup);
  afterEach(fx.teardown);

  it('links the registration to the widget and the control id to its readers', async () => {
    fx.write('widgets/base.php', `<?php
abstract class Demo_Base_Widget extends \\Elementor\\Widget_Base {
    protected function add_shared() {
        $this->add_control('demo_color', []);
    }
}
`);
    fx.write('widgets/card.php', `<?php
class Demo_Card_Widget extends Demo_Base_Widget {
    protected function register_controls() {
        $this->add_control('demo_title', ['type' => 'text']);
        $this->add_responsive_control('demo_gap', []);
        $repeater->add_control('demo_row', []);
        $this->add_control($dynamic, []);
    }
    protected function render() {
        $settings = $this->get_settings_for_display();
        echo $settings['demo_title'] . $settings['demo_color'] . $settings['demo_row'];
        $settings['demo_gap'] = 1;
        $other['demo_gap'] = $other['demo_title'];
    }
    protected function content_template() {
        return $this->get_settings_for_display('demo_gap');
    }
}
`);
    fx.write('plugin.php', `<?php
function demo_register_widgets($widgets_manager) {
    $widgets_manager->register(new \\Demo_Card_Widget());
    $widgets_manager->register(new Demo_Unrelated());
}
class Demo_Unrelated { public function render() {} }
`);
    expect(await fx.edges('wp-widget')).toEqual([
      'demo_register_widgets -> Demo_Card_Widget::register_controls',
      'demo_register_widgets -> Demo_Card_Widget::render',
    ]);
    expect(await fx.edges('wp-data')).toEqual([
      'Demo_Base_Widget::add_shared -> demo_color',
      'Demo_Card_Widget::content_template -> demo_gap',
      'Demo_Card_Widget::register_controls -> demo_gap',
      'Demo_Card_Widget::register_controls -> demo_title',
      'Demo_Card_Widget::render -> demo_color',
      'Demo_Card_Widget::render -> demo_title',
    ]);
  });
});
