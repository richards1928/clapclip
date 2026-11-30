import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import assert from 'assert';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tempDir = path.resolve(__dirname, '../temp');
const testDbPath = path.resolve(tempDir, 'test_clipper.db');

// Ensure temp/ directory exists
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir, { recursive: true });
}

// 1. ISOLATE DATABASE PATH BEFORE IMPORTING/INITIALIZING DB
process.env.DATABASE_PATH = testDbPath;
process.env.NODE_ENV = 'test';
if (!process.env.ENCRYPTION_KEY) {
  process.env.ENCRYPTION_KEY = 'test_encryption_key_for_isolated_unit_tests_32ch';
}

// Import database methods after setting environment
import * as db from '../src/db.js';

async function runTests() {
  console.log('--- Starting SQLite Database Tests ---');
  console.log(`Active Test Database Path: ${db.getDatabasePath()}`);

  // CRITICAL SAFETY ASSERTION: Ensure test database path is NEVER production clipper.db
  const prodDbPath = path.resolve(__dirname, '../clipper.db');
  assert.notStrictEqual(
    path.resolve(db.getDatabasePath()),
    prodDbPath,
    'CRITICAL SAFETY ERROR: Test database path must NEVER be the production clipper.db!'
  );

  try {
    // 1. Init Database on isolated test file
    await db.initDatabase();
    console.log('✓ Isolated test database tables created successfully.');
    
    // 2. Clear test database tables (isolated to testDbPath)
    await db.runQuery("DELETE FROM channels");
    await db.runQuery("DELETE FROM uploads");
    await db.runQuery("DELETE FROM playlists");
    
    const ownerA = 'visitor_owner_alice_12345';
    const ownerB = 'visitor_owner_bob_67890';

    // 3. Test saveChannel & getChannels scoped to ownerA
    const testChannelA = {
      channelId: 'UC123456789',
      ownerId: ownerA,
      channelName: 'Alice YouTube Channel',
      channelAvatar: 'https://avatar.url/alice',
      clientId: 'client_id_secret_a',
      clientSecret: 'client_secret_secret_a',
      accessToken: 'access_alice',
      refreshToken: 'refresh_alice',
      expiresAt: Date.now() + 3600000
    };
    
    await db.saveChannel(testChannelA);
    console.log('✓ saveChannel succeeded for ownerA.');
    
    // Test ownerA can see their channel
    const channelsA = await db.getChannels(ownerA);
    assert.strictEqual(channelsA.length, 1);
    assert.strictEqual(channelsA[0].channelId, 'UC123456789');
    assert.strictEqual(channelsA[0].channelName, 'Alice YouTube Channel');
    assert.strictEqual(channelsA[0].status, 'connected');
    console.log('✓ getChannels matched successfully for ownerA.');
    
    // CRITICAL MULTI-TENANT TEST: ownerB sees NOTHING connected
    const channelsB = await db.getChannels(ownerB);
    assert.strictEqual(channelsB.length, 0, 'CRITICAL: ownerB must NOT see channels owned by ownerA!');
    
    // Unauthenticated/unidentified visitor sees NOTHING
    const emptyVisitorChannels = await db.getChannels(null);
    assert.strictEqual(emptyVisitorChannels.length, 0, 'CRITICAL: Visitor without ownerId must see empty channel list!');
    console.log('✓ Per-visitor channel isolation verified: Visitor B cannot see Visitor A channel.');

    // 4. Test getChannelCredentials
    const credsA = await db.getChannelCredentials('UC123456789', ownerA);
    assert.ok(credsA);
    assert.strictEqual(credsA.client_secret, 'client_secret_secret_a');
    assert.strictEqual(credsA.refresh_token, 'refresh_alice');
    console.log('✓ getChannelCredentials retrieved secrets correctly for ownerA.');

    const credsB = await db.getChannelCredentials('UC123456789', ownerB);
    assert.strictEqual(credsB, null, 'CRITICAL: ownerB must NOT access credentials of ownerA channel!');
    console.log('✓ Credential isolation verified: 404/null returned for unowned channel request.');
    
    // 5. Multi-Tenant Channel Independence:
    // Both Alice and Bob connect the SAME YouTube channel ID, each keeping independent tokens!
    const testChannelB = {
      channelId: 'UC123456789',
      ownerId: ownerB,
      channelName: 'Alice YouTube Channel (Bob View)',
      channelAvatar: 'https://avatar.url/alice',
      clientId: 'client_id_secret_b',
      clientSecret: 'client_secret_secret_b',
      accessToken: 'access_bob',
      refreshToken: 'refresh_bob',
      expiresAt: Date.now() + 7200000
    };
    await db.saveChannel(testChannelB);
    
    const credsBAfterConnect = await db.getChannelCredentials('UC123456789', ownerB);
    assert.ok(credsBAfterConnect);
    assert.strictEqual(credsBAfterConnect.refresh_token, 'refresh_bob');
    // Ensure Alice credentials were NOT overwritten
    const credsARecheck = await db.getChannelCredentials('UC123456789', ownerA);
    assert.strictEqual(credsARecheck.refresh_token, 'refresh_alice');
    console.log('✓ Multi-tenant independence verified: Same YouTube channel can be connected by two visitors with isolated tokens.');

    // 6. Test updateChannelTokens
    await db.updateChannelTokens('UC123456789', ownerA, 'new_access_token_a', 9999999999);
    const updatedCredsA = await db.getChannelCredentials('UC123456789', ownerA);
    assert.strictEqual(updatedCredsA.access_token, 'new_access_token_a');
    assert.strictEqual(updatedCredsA.expires_at, 9999999999);
    console.log('✓ updateChannelTokens updated tokens correctly for ownerA.');
    
    // 7. Test savePlaylists & getCachedPlaylists
    const testPlaylists = [
      { id: 'PL1', title: 'Tutorials' },
      { id: 'PL2', title: 'Highlights' }
    ];
    await db.savePlaylists('UC123456789', ownerA, testPlaylists);
    console.log('✓ savePlaylists succeeded for ownerA.');
    
    const cachedPlaylistsA = await db.getCachedPlaylists('UC123456789', ownerA);
    assert.strictEqual(cachedPlaylistsA.length, 2);
    assert.strictEqual(cachedPlaylistsA[0].id, 'PL1');
    assert.strictEqual(cachedPlaylistsA[0].title, 'Tutorials');
    
    const cachedPlaylistsB = await db.getCachedPlaylists('UC123456789', ownerB);
    assert.strictEqual(cachedPlaylistsB.length, 0, 'CRITICAL: Playlists must be isolated per owner!');
    console.log('✓ getCachedPlaylists verified with strict owner isolation.');
    
    // 8. Test createUploadLog & getUploadLogs
    const testUpload = {
      videoId: 'dQw4w9WgXcQ',
      title: 'Testing Clip Upload Log',
      startTime: 5.0,
      endTime: 15.0,
      playlistId: 'PL1',
      channelId: 'UC123456789',
      ownerId: ownerA
    };
    
    const logId = await db.createUploadLog(testUpload);
    assert.ok(logId);
    console.log('✓ createUploadLog succeeded with ownerA.');
    
    let logsA = await db.getUploadLogs(ownerA);
    assert.strictEqual(logsA.length, 1);
    assert.strictEqual(logsA[0].id, logId);
    assert.strictEqual(logsA[0].status, 'pending');
    assert.strictEqual(logsA[0].channelName, 'Alice YouTube Channel');
    assert.strictEqual(logsA[0].playlistTitle, 'Tutorials');
    
    let logsB = await db.getUploadLogs(ownerB);
    assert.strictEqual(logsB.length, 0, 'CRITICAL: Upload history must never leak across visitor sessions!');
    console.log('✓ getUploadLogs verified with strict per-visitor privacy.');
    
    // 9. Test updateUploadLog (completed)
    await db.updateUploadLog(logId, 'completed', { youtubeVideoId: 'newYTVideoId' });
    logsA = await db.getUploadLogs(ownerA);
    assert.strictEqual(logsA[0].status, 'completed');
    assert.strictEqual(logsA[0].youtubeVideoId, 'newYTVideoId');
    console.log('✓ updateUploadLog (completed) matched successfully.');
    
    // 10. Test deleteChannel (cascade test)
    await db.deleteChannel('UC123456789', ownerA);
    const emptyChannelsA = await db.getChannels(ownerA);
    assert.strictEqual(emptyChannelsA.length, 0);
    
    const emptyPlaylistsA = await db.getCachedPlaylists('UC123456789', ownerA);
    assert.strictEqual(emptyPlaylistsA.length, 0);
    
    const emptyLogsA = await db.getUploadLogs(ownerA);
    assert.strictEqual(emptyLogsA.length, 0);
    
    // Ensure Bob's connection is intact after Alice disconnected hers
    const bStillConnected = await db.getChannels(ownerB);
    assert.strictEqual(bStillConnected.length, 1, 'Deleting Alice connection must not affect Bob connection!');
    console.log('✓ deleteChannel successfully deleted only caller channel and cascaded logs.');
    
    // 11. Test ADMIN_CLAIM_TOKEN
    process.env.ADMIN_CLAIM_TOKEN = 'secret_admin_claim_token_123';
    // Insert an orphaned row with NULL owner_id
    await db.runQuery(`
      INSERT INTO channels (channel_id, owner_id, channel_name, status, created_at)
      VALUES ('UC_ORPHAN', NULL, 'Orphaned Channel', 'connected', 1000)
    `);
    
    // Verify orphaned row is hidden from all visitors
    const hiddenFromA = await db.getChannels(ownerA);
    assert.strictEqual(hiddenFromA.length, 0);
    
    // Claim orphaned row using token
    await db.claimOrphanedRows(ownerA, 'secret_admin_claim_token_123');
    const claimedByA = await db.getChannels(ownerA);
    assert.strictEqual(claimedByA.length, 1);
    assert.strictEqual(claimedByA[0].channelId, 'UC_ORPHAN');
    console.log('✓ claimOrphanedRows successfully claimed unowned rows using ADMIN_CLAIM_TOKEN.');

    console.log('\n--- All Database Tests Passed Successfully! ---');

  } finally {
    // Clean up test connection and remove temporary test database file
    await db.closeDb();
    if (fs.existsSync(testDbPath)) {
      try {
        fs.unlinkSync(testDbPath);
        console.log('✓ Isolated test database cleaned up.');
      } catch (err) {
        console.warn('Notice: Could not unlink test database:', err.message);
      }
    }
  }
}

runTests().catch(err => {
  console.error('Test Failed:', err);
  process.exit(1);
});
