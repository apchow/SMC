# AgriBench v3

Back to [AgriBench](../README.md).

v3 is [v2](../v2/README.md) with the field presets as they are now: AgriRover V5 in every field except the Rover v2 and v3 presets, with a 20.1 s probe stop. Each world in [worlds/](worlds/) extends its frozen v2 world and lists only what changed. Scores from v2 and v3 do not compare.

    uv run --frozen agrisim suite --suite benchmarks/v3 --tier quick --workers 4 --fail-on hard
