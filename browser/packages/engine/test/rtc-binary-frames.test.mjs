// A binary WebRTC data-channel payload reaches page.streams as bounded base64 instead of an empty
// string, so a Protobuf or stream decoder actually receives the bytes.
import assert from "node:assert/strict";
import test from "node:test";

const events = [];
globalThis.chrome = {
  debugger: {
    sendCommand: async () => ({}),
    onEvent: { addListener: (listener) => events.push(listener) },
    onDetach: { addListener() {} },
  },
  tabs: { onRemoved: { addListener() {} } },
  runtime: { onInstalled: { addListener() {} } },
  storage: {},
  action: {
    setBadgeText: async () => {},
    setBadgeBackgroundColor: async () => {},
    setTitle: async () => {},
  },
};
const { BINARY_MAX } = await import("../dist/native-browser-realtime.js");
const { RTC_TAP, recordFrame, rtcTapSource, streamsCall, streamsTabForTest } =
  await import("../dist/native-browser-streams.js");

/** The tap's page script, run against a stand-in window and RTCDataChannel prototype. */
function tap() {
  const sent = [];
  const proto = { send: (data) => data, addEventListener() {} };
  function FakeRTC() {}
  FakeRTC.prototype = proto;
  const window = {
    RTCDataChannel: FakeRTC,
    [RTC_TAP.binding]: (text) => sent.push(JSON.parse(text)),
  };
  new Function("window", "RTCDataChannel", "Blob", "btoa", "location", rtcTapSource())(
    window,
    FakeRTC,
    Blob,
    btoa,
    { origin: "https://app.test" },
  );
  return { sent, channel: { label: "chat" }, proto };
}

test("a binary data-channel message keeps its bytes as base64", () => {
  const { sent, channel, proto } = tap();
  proto.send.call(channel, new Uint8Array([1, 2, 3, 250, 251]).buffer);
  assert.equal(sent[0].binary, true);
  assert.equal(sent[0].data, "AQID+vs=");
  assert.equal(sent[0].url, "https://app.test#datachannel:chat");
  // A string stays text, unchanged.
  proto.send.call(channel, "hello");
  assert.deepEqual([sent[1].binary, sent[1].data], [false, "hello"]);
});

test("a Blob payload arrives as base64 once its bytes are read", async () => {
  const { sent, channel, proto } = tap();
  proto.send.call(channel, new Blob([new Uint8Array([9, 8, 7])]));
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(sent[0].binary, true);
  assert.deepEqual([...Buffer.from(sent[0].data, "base64")], [9, 8, 7]);
});

test("a large binary payload is capped at BINARY_MAX base64 characters", () => {
  const { sent, channel, proto } = tap();
  proto.send.call(channel, new Uint8Array(20_000).fill(7).buffer);
  assert.equal(sent[0].data.length, BINARY_MAX);
  assert.equal(sent[0].data.length % 4, 0);
  assert.equal(Buffer.from(sent[0].data, "base64").length, (BINARY_MAX / 4) * 3);
});

test("a binary data-channel frame is stored as base64 with its byte count", async () => {
  streamsTabForTest(31);
  recordFrame(31, {
    kind: "webrtc",
    direction: "sent",
    stream: "chat",
    url: "https://app.test/#datachannel:chat",
    data: "AQID+vs=",
    binary: true,
  });
  const [frame] = await streamsCall(31, "list", {});
  assert.equal(frame.format, "binary");
  assert.equal(frame.data, "AQID+vs=");
  assert.equal(frame.bytes, 5);
  assert.equal(frame.truncated, false);
});
