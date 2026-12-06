'use strict';

let seq = 0;
self.onmessage = function (event) {
  seq += 1;
  self.postMessage({ id: seq, echo: event.data });
};

setInterval(function () {
  self.postMessage({ type: 'ping', at: Date.now() });
}, 5000);
