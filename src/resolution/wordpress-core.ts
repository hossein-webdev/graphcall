/**
 * Functions WordPress itself defines and a plugin cannot (two definitions are a
 * fatal error): a project that has one has a stand-in, in a test tool or an
 * analyser's stubs, and the plugin's own calls run core's.
 * shortcut: the ones plugins call most; add a name when a stand-in for it is linked.
 */
const CORE = new Set(`
absint add_action add_filter add_menu_page add_meta_box add_option add_post_meta add_rewrite_rule add_role add_settings_error
add_settings_field add_settings_section add_shortcode add_submenu_page add_user_meta admin_url apply_filters checked
check_admin_referer check_ajax_referer current_time current_user_can delete_option delete_post_meta delete_site_transient
delete_transient delete_user_meta did_action disabled do_action do_shortcode doing_action doing_filter dbDelta
esc_attr esc_attr__ esc_attr_e esc_html esc_html__ esc_html_e esc_js esc_sql esc_textarea esc_url esc_url_raw
flush_rewrite_rules get_bloginfo get_current_blog_id get_current_screen get_current_user_id get_option get_permalink get_plugin_data
get_post get_post_meta get_post_type get_posts get_query_var get_role get_site_option get_site_transient get_site_url get_stylesheet_directory
get_template_directory get_template_part get_term get_term_by get_terms get_the_ID get_the_title get_transient get_user_by
get_user_meta get_userdata get_users has_action has_filter has_shortcode home_url is_admin is_front_page is_multisite is_page
is_plugin_active is_single is_singular is_ssl is_user_logged_in is_wp_error load_plugin_textdomain locate_template
maybe_serialize maybe_unserialize network_admin_url number_format_i18n paginate_links plugin_basename plugin_dir_path plugin_dir_url
plugins_url post_type_exists register_activation_hook register_block_type register_deactivation_hook register_post_type
register_rest_route register_setting register_taxonomy register_uninstall_hook remove_action remove_all_actions remove_all_filters
remove_filter remove_query_arg rest_ensure_response rest_url sanitize_email sanitize_file_name sanitize_hex_color sanitize_key
sanitize_text_field sanitize_textarea_field sanitize_title selected set_site_transient set_transient settings_errors settings_fields
shortcode_atts site_url submit_button switch_to_blog restore_current_blog taxonomy_exists trailingslashit untrailingslashit
update_option update_post_meta update_site_option update_user_meta wp_add_inline_script wp_add_inline_style wp_cache_delete
wp_cache_get wp_cache_set wp_clear_scheduled_hook wp_delete_attachment wp_delete_file wp_delete_post wp_die
wp_doing_ajax wp_doing_cron wp_enqueue_media wp_enqueue_script wp_enqueue_style wp_generate_uuid4 wp_get_attachment_image_url
wp_get_attachment_url wp_get_referer wp_get_upload_dir wp_insert_attachment wp_insert_post wp_insert_term
wp_is_mobile wp_json_encode wp_kses wp_kses_post wp_localize_script wp_mkdir_p wp_next_scheduled wp_nonce_field wp_nonce_url
wp_parse_args wp_parse_url wp_register_script wp_register_style wp_remote_get wp_remote_post wp_remote_request
wp_remote_retrieve_body wp_remote_retrieve_header wp_remote_retrieve_response_code wp_reset_postdata wp_safe_remote_get
wp_safe_remote_post wp_schedule_event wp_schedule_single_event wp_script_is wp_send_json wp_send_json_error wp_send_json_success
wp_set_object_terms wp_strip_all_tags wp_trash_post wp_trim_words wp_unschedule_event wp_unschedule_hook wp_unslash wp_update_post
wp_upload_dir wp_verify_nonce __ _e _n _x _nx add_query_arg
`.trim().split(/\s+/));

/** Whether a PHP call of `name` runs WordPress's own function and not the one at `definedIn`. */
export const isWordPressCoreCall = (name: string, definedIn: string): boolean =>
  CORE.has(name) && !/(?:^|\/)wp-(?:includes|admin)\//.test(definedIn);
