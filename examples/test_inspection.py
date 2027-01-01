"""Local contract checks for the inspection script's CPA v8 transport."""
import io
import json
import unittest
import urllib.error
from unittest.mock import patch

import inspection


def response(data):
    return io.BytesIO(json.dumps(data).encode())


def manifest(generation):
    return response({"plugins": [{
        "id": inspection.PLUGIN_ID, "registered": True, "effective_enabled": True,
        "runtime_generation": generation, "artifact_sha256": "a" * 64,
    }]})


def mismatch():
    return urllib.error.HTTPError("https://fixture.test", 409, "changed", {},
                                  response({"error": "plugin_generation_mismatch"}))


@patch("urllib.request.urlopen")
class InspectionTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(inspection.plugin_headers.cache_clear)

    def test_scoped_read_refreshes_once(self, http):
        http.side_effect = [manifest(4), mismatch(), manifest(5), response({"credentials": []}),
                            response({"status": "ok"})]
        self.assertEqual(inspection.state(), {})
        inspection.api("PATCH", "/v8/management/credentials/fields", {"name": "fixture", "priority": 1})
        requests = [call.args[0] for call in http.call_args_list]
        route = "/v8/management/plugin-routes/omcpa-codex-candy-eval/plugins/omcpa-codex-candy-eval/state"
        self.assertEqual([req.selector for req in requests], [
            "/v8/management/plugins", route, "/v8/management/plugins", route,
            "/v8/management/credentials/fields",
        ])
        for req, generation in zip(requests, [None, "4", None, "5", None]):
            headers = {key.lower(): value for key, value in req.header_items()}
            self.assertEqual(headers.get("x-cpa-plugin-generation"), generation)
            self.assertEqual(headers.get("x-cpa-plugin-sha256"), "a" * 64 if generation else None)

    def test_no_write_replay(self, http):
        http.side_effect = [manifest(5), mismatch()]
        with self.assertRaises(SystemExit):
            inspection.api("POST", inspection.PLUGIN + "/candy/run", {})
        self.assertEqual(http.call_count, 2)

    def test_no_legacy_fallback(self, http):
        with self.assertRaises(ValueError):
            inspection.api("GET", "/v0/management/plugins")
        http.assert_not_called()
        http.return_value = manifest(0)
        with self.assertRaises(SystemExit):
            inspection.state()
        self.assertEqual(http.call_count, 1)


if __name__ == "__main__":
    unittest.main()
