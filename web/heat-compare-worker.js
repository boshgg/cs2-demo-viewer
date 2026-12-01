'use strict';
importScripts('./analysis-core.js', './heat-compare.js');
self.onmessage = ({data}) => {
  try {
    self.postMessage({match: self.ReplayHeatCompare.summarize(data.demo, data.filter, data.geometry, self.ReplayAnalysis)});
  } catch (error) { self.postMessage({error: error.message}); }
};
