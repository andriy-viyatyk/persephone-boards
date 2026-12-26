(() => {
  const controller = new window.AudioRecorderController();
  // For agents and debugging: the page's state and engine, e.g. audioRecorder.engine.read(startFrame, count).
  window.audioRecorder = controller;
  controller.start();
})();
