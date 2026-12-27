import { parentPort, workerData } from 'node:worker_threads'
import { Workspace, indexWorkspace, stats } from '../src/index'

indexWorkspace(new Workspace(workerData.root)).then(
  (graph) => parentPort!.postMessage({ summary: stats(graph) }),
  (error) => parentPort!.postMessage({ error: error.message }),
)
