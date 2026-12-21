import { MongoClient, ObjectId } from "mongodb";

let activeClient = null;
let dbConnection = null;
let connectionPromise = null;

function createInvalidIdError(id) {
    const error = new Error(`Invalid ObjectId: ${id}`);
    error.statusCode = 400;
    return error;
}

export function resetDbConnection() {
    const clientToClose = activeClient;
    dbConnection = null;
    connectionPromise = null;
    activeClient = null;

    if (clientToClose && typeof clientToClose.close === 'function') {
        Promise.resolve(clientToClose.close()).catch(() => {});
    }
}

export async function connectToDatabase(options = {}) {
    if (dbConnection) {
        return dbConnection;
    }

    if (connectionPromise) {
        return connectionPromise;
    }

    connectionPromise = (async () => {
        let client = null;
        try {
            const uri = options.uri ?? process.env.MONGODB_URI;
            if (!options.clientFactory && (!uri || typeof uri !== 'string' || !uri.trim())) {
                throw new Error("MONGODB_URI environment variable is not configured.");
            }

            client = options.clientFactory
                ? options.clientFactory(uri)
                : new MongoClient(uri, {
                    maxPoolSize: 20,
                    minPoolSize: 0
                });

            const resetIfCurrent = () => {
                if (activeClient === client) {
                    dbConnection = null;
                    connectionPromise = null;
                    activeClient = null;
                }
            };

            if (typeof client.on === 'function') {
                client.on('close', resetIfCurrent);
                client.on('topologyClosed', resetIfCurrent);
                client.on('error', resetIfCurrent);
            }

            activeClient = client;
            await client.connect();

            dbConnection = client.db(options.dbName || 'qa_audits');
            console.log("Successfully connected to MongoDB Atlas");
            return dbConnection;
        } catch (error) {
            if (activeClient === client || activeClient === null) {
                dbConnection = null;
                connectionPromise = null;
                activeClient = null;
            }
            console.error("MongoDB Connection Error:", error);
            throw error;
        }
    })();

    return connectionPromise;
}

export const getActiveRecruiters = async (db) => {
    try {
        if (!db) {
            throw new Error("Database connection is required");
        }
        const targetCollection = db.collection('recruiters_list');
        const recruiterNames = await targetCollection.find({}).toArray();
        return recruiterNames;
    } catch (error) {
        console.error(`Error fetching recruiter names: ${error.message}`);
        return [];
    }
};

export const fetchQAChecklist = async (db) => {
    try {
        if (!db) {
            throw new Error("Database connection is required");
        }
        const targetCollection = db.collection('qa_checklist');
        const qaChecklist = await targetCollection.find({}).toArray();
        return qaChecklist;
    } catch (error) {
        console.error(`Error fetching QA Checklist: ${error.message}`);
        throw error;
    }
};

export const addQAChecklist = async (db, checklistData) => {
    try {
        if (!db) {
            throw new Error("Database connection is required");
        }
        const targetCollection = db.collection('qa_checklist');
        return await targetCollection.insertOne(checklistData);
    } catch (error) {
        console.error(`Error adding new QA checklist criteria: ${error.message}`);
        throw error;
    }
};

export const deleteQAChecklist = async (db, id) => {
    if (!ObjectId.isValid(id)) {
        throw createInvalidIdError(id);
    }
    try {
        if (!db) {
            throw new Error("Database connection is required");
        }
        const targetCollection = db.collection('qa_checklist');
        return await targetCollection.deleteOne({ _id: new ObjectId(id) });
    } catch (error) {
        console.error(`Error deleting QA checklist criteria: ${error.message}`);
        throw error;
    }
};

export const updateQAChecklist = async (db, id, updatedFields) => {
    if (!ObjectId.isValid(id)) {
        throw createInvalidIdError(id);
    }
    try {
        if (!db) {
            throw new Error("Database connection is required");
        }
        const targetCollection = db.collection('qa_checklist');
        return await targetCollection.updateOne(
            { _id: new ObjectId(id) },
            { $set: updatedFields }
        );
    } catch (error) {
        console.error(`Error updating QA Checklist: ${error.message}`);
        throw error;
    }
};
