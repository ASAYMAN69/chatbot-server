UPDATE api_keys
   SET input_cost_per_token = COALESCE(
         input_cost_per_token,
         (SELECT default_input_cost_per_token FROM pricing_settings WHERE id = 1)),
       output_cost_per_token = COALESCE(
         output_cost_per_token,
         (SELECT default_output_cost_per_token FROM pricing_settings WHERE id = 1));

ALTER TABLE api_keys ALTER COLUMN input_cost_per_token SET NOT NULL;
ALTER TABLE api_keys ALTER COLUMN output_cost_per_token SET NOT NULL;

DROP TABLE IF EXISTS pricing_settings;
