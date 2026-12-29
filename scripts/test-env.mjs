// The Node test runner injects FORCE_COLOR into isolated test workers when
// it colorizes their output. Rume's bridge tests deliberately set NO_COLOR
// for spawned CLI children and assert that stderr stays clean. Inheriting
// FORCE_COLOR at the same time makes Node print a warning before the test's
// own code can run, which is an environment leak rather than a CLI failure.
// Clear the runner's override only for test-worker processes.
if (process.env.NODE_TEST_CONTEXT) {
  delete process.env.FORCE_COLOR
}
