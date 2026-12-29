use std::collections::HashSet;
use std::path::Path;
use std::time::Instant;

use sprite_forge_lib::client_assets::appearances::parse_appearances;
use sprite_forge_lib::client_assets::sheets::ensure_converted_spr;
use sprite_forge_lib::client_assets::Catalog;

fn main() -> Result<(), String> {
	let args: Vec<String> = std::env::args().collect();
	let (Some(catalog_path), Some(cache_dir)) = (args.get(1), args.get(2)) else {
		return Err("usage: diag_client_assets <catalog-content.json> <cache-dir|->".into());
	};

	let started = Instant::now();
	let catalog = Catalog::open(catalog_path)?;
	let parsed = parse_appearances(&catalog.read_appearances()?, &catalog.layout)?;
	println!(
		"items={} outfits={} effects={} missiles={} tiles={} parsed in {:?}",
		parsed.items.len(),
		parsed.outfits.len(),
		parsed.effects.len(),
		parsed.missiles.len(),
		catalog.layout.tile_count(),
		started.elapsed()
	);

	let things = || parsed.items.iter().chain(&parsed.outfits).chain(&parsed.effects).chain(&parsed.missiles);
	let used: HashSet<u32> = things().flat_map(|t| t.sprite_index.iter().copied()).collect();
	println!("distinct tiles used={} blank references={}", used.len(), used.contains(&0));

	if cache_dir != "-" {
		let started = Instant::now();
		let spr = ensure_converted_spr(&catalog.dir, &catalog.layout, Path::new(cache_dir), |_, _| {})?;
		let size = std::fs::metadata(&spr).map_err(|e| e.to_string())?.len();
		println!("{} ({} MB) in {:?}", spr.display(), size >> 20, started.elapsed());
	}
	Ok(())
}
