// Models a new process reading one disposable synthetic journal after ACK loss.
import { readFileSync } from 'node:fs'
import { trialCommit } from '../../adapters/trial-commit.mjs'
const { dir, key, plan, peer } = JSON.parse(readFileSync(0, 'utf8'))
peer.call = async (name, { ticket }) => {
  if (name !== 'result' || ticket !== peer.proof.ticket) throw Error('Refuse dispatch')
  return peer.proof
}
const trial = trialCommit({ dir, secret: Buffer.from(key, 'hex'), plan, peer })
console.log(await trial.reconcile())
