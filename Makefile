.DEFAULT_GOAL := check
.PHONY: dev lint build test test-fuseaux check perf
.PHONY: bench-up bench-down bench-seed test-integration test-pannes
.PHONY: recette-lecture
.PHONY: e2e e2e-compat captures

PYTHON_RECETTE ?= $(shell command -p -v python3 || command -v python3)

dev lint build: web/node_modules/.installed .env.example

dev:
	bash scripts/dev.sh

lint:
	cargo fmt --manifest-path server/Cargo.toml --all --check
	cargo clippy --manifest-path server/Cargo.toml --locked --workspace --all-targets -- -D warnings
	npm --prefix web run lint

build:
	npm --prefix web run build
	cargo build --manifest-path server/Cargo.toml --locked --release

test: web/node_modules/.installed
	cargo test --manifest-path server/Cargo.toml --locked --workspace
	npm --prefix web test

# Rejoue les tests du front aux deux bouts des fuseaux, UTC−12 et UTC+14 : un test qui
# ne vaut qu’en UTC y échoue.
test-fuseaux: web/node_modules/.installed
	PLI_TESTS_FUSEAU=Etc/GMT+12 npm --prefix web test
	PLI_TESTS_FUSEAU=Pacific/Kiritimati npm --prefix web test

check: lint build test

bench-up:
	docker compose -f bench/docker-compose.yml up --wait --wait-timeout 90

bench-down:
	docker compose -f bench/docker-compose.yml --profile '*' down --volumes

bench-seed: export DATASET ?= base
bench-seed: export SEED ?= 42
bench-seed: export SERVEUR ?= greenmail
bench-seed:
	python3 bench/seed.py "$$DATASET" --seed "$$SEED" --serveur "$$SERVEUR"

test-integration:
	bash bench/test-integration.sh

test-pannes: web/node_modules/.installed
	bash bench/test-pannes.sh

# Les parcours du jalon Avancé joignent une fausse API Infomaniak et le Dex du banc.
e2e: build e2e/node_modules/.installed
	cargo build --manifest-path server/Cargo.toml --locked -p pli-acceptance --bin fausse-api-infomaniak
	node bench/navigation.mjs --preparer
	COMPOSE_PROFILES=federation bash bench/avec-greenmail.sh npm --prefix e2e test

# Compatibilité : Chromium, Firefox et WebKit, chacun en 390 × 844 et en 1440 × 900.
e2e-compat: build e2e/node_modules/.installed
	node bench/navigation.mjs --preparer
	npm --prefix e2e exec -- playwright install firefox webkit
	bash bench/avec-greenmail.sh npm --prefix e2e run compat

# Recette visuelle : chaque écran du cahier aux trois formats, dans docs/recette/captures/<jour>/.
captures: build e2e/node_modules/.installed
	node bench/navigation.mjs --preparer
	bash bench/avec-greenmail.sh npm --prefix e2e run captures

# Banc de mesure des budgets de latence, hors CI : environ une heure, puis le rapport.
perf: build e2e/node_modules/.installed
	cargo build --manifest-path server/Cargo.toml --locked -p pli-acceptance --bin fausse-api-infomaniak
	node bench/navigation.mjs --preparer
	rm -rf target/perf/traces
	COMPOSE_PROFILES=federation bash bench/avec-greenmail.sh npm --prefix e2e run perf
	node e2e/perf/rapport.mjs target/perf/traces docs/mesures bench/traces/perf

e2e/node_modules/.installed: e2e/package.json e2e/package-lock.json
	npm --prefix e2e ci
	touch $@

recette-lecture:
	@cargo build --manifest-path server/Cargo.toml --locked --release --bin webmail-server --target-dir "$${CARGO_TARGET_DIR:-server/target}"
	@"$(PYTHON_RECETTE)" -B bench/recette_lecture.py "$${CARGO_TARGET_DIR:-server/target}/release/webmail-server"

web/node_modules/.installed: web/package.json web/package-lock.json
	npm --prefix web ci
	touch $@

.env.example: config/example.env
	cp $< $@
