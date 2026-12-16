// Database-backed specs (tests/db): a dedicated TEST database or nothing
// (audit item 18). Never the DATABASE_URL in .env.
import { applyTestDatabaseEnv } from './tests/helpers/test-env'

applyTestDatabaseEnv()
