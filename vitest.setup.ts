// Runs before every test file. Points the run at a dedicated test database and
// refuses to start otherwise (audit item 18): never the DATABASE_URL in .env.
import { applyTestDatabaseEnv } from './tests/helpers/test-env'

applyTestDatabaseEnv()
