// Unit specs (tests/int): mocked Payload, no database. Whatever .env says, the
// run points at an unreachable placeholder (audit items 18, 41).
import { applyUnitTestEnv } from './tests/helpers/test-env'

applyUnitTestEnv()
